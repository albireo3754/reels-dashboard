import Darwin
import Foundation
import PhotosIndexCore
import PhotosIndexExport
import PhotosIndexPhotos

enum PhotoLibrarySyncError: Error { case invalidArguments, assetNotFound }

struct LibraryScanAsset: Codable, Equatable, Sendable {
    let id: String
    let capturedAt: Date?
    let mediaKind: MediaKind
    let publicFilename: String?
    let isScreenshot: Bool
    let expectedBytes: Int64?
}

struct LibraryScanPayload: Codable, Equatable, Sendable {
    let date: String
    let assets: [LibraryScanAsset]
    /// Visits of the day (the coarse grouping).
    let groups: [CaptureGroup]
}

/// Reads one capture day and copies single assets for the daily sync. It keeps no state
/// between requests and never touches the current date index (`IndexRuntime`).
final class PhotoLibrarySyncService: @unchecked Sendable {
    private let library: any PhotoLibraryReading
    private let supportRoot: URL
    private let timezone: TimeZone
    private let makeMaterializer: @Sendable (@escaping MaterializeWriteGuard) -> any PhotoAssetMaterializing
    private let freeBytes: @Sendable (URL) -> Int64?
    private let registry = SyncCopyRegistry()

    init(
        library: any PhotoLibraryReading,
        supportRoot: URL,
        timezone: TimeZone,
        makeMaterializer: @escaping @Sendable (@escaping MaterializeWriteGuard) -> any PhotoAssetMaterializing = {
            PhotoKitAssetMaterializer(beforeWrite: $0)
        },
        freeBytes: @escaping @Sendable (URL) -> Int64? = PhotoLibrarySyncService.availableBytes
    ) {
        self.library = library
        self.supportRoot = supportRoot
        self.timezone = timezone
        self.makeMaterializer = makeMaterializer
        self.freeBytes = freeBytes
    }

    func scan(date: String) throws -> LibraryScanPayload {
        let (start, end) = try day(date)
        let assets = try library.scanAssets(from: start, to: end)
        let captured = Dictionary(assets.map { ($0.id, $0.capturedAt) }, uniquingKeysWith: { first, _ in first })
        let groups = AssetGrouper().group(
            assets.map(\.groupingAsset), timezone: timezone, coarse: .coarseDefault, fine: .fineDefault
        ).map { session in
            let dates = session.assetIDs.compactMap { captured[$0] ?? nil }.sorted()
            return CaptureGroup(
                id: session.id, level: .coarse, localDate: session.localDate,
                start: dates.first, end: dates.last, assetIDs: session.assetIDs, warnings: []
            )
        }
        return LibraryScanPayload(
            date: date,
            assets: assets.map {
                LibraryScanAsset(
                    id: $0.id, capturedAt: $0.capturedAt, mediaKind: $0.mediaKind,
                    publicFilename: $0.publicFilename, isScreenshot: $0.isScreenshot, expectedBytes: $0.expectedBytes
                )
            },
            groups: groups
        )
    }

    /// Room kept above the reserve for what the chunk sizes do not show: partly filled
    /// blocks, the file list, the import record and the report.
    static let headroomBytes: Int64 = 4 * 1024 * 1024

    /// Copies one asset. Nothing is written when it would leave less than `reserveBytes`
    /// free, or when the free space cannot be read.
    func materialize(date: String, assetID: String, reserveBytes: Int64) throws -> MediaMaterializationPayload {
        let (start, end) = try day(date)
        guard reserveBytes >= 0 else { throw PhotoLibrarySyncError.invalidArguments }
        guard let asset = try library.asset(id: assetID, from: start, to: end) else {
            throw PhotoLibrarySyncError.assetNotFound
        }
        let root = supportRoot
        let freeBytes = self.freeBytes
        let space = CopySpace(reserve: reserveBytes + Self.headroomBytes) { freeBytes(root) }
        let materializer = makeMaterializer { try space.take(Int64($0)) }
        return try EditorSourceService(supportRoot: supportRoot, materializer: materializer).materializeForSync(
            asset: asset, registry: registry,
            beforeCopy: { try space.require(asset.expectedBytes ?? 0) },
            beforeCommit: { try space.requireReserve(reserveBytes) }
        )
    }

    private func day(_ value: String) throws -> (Date, Date) {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timezone
        formatter.dateFormat = "yyyy-MM-dd"
        formatter.isLenient = false
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timezone
        guard let start = formatter.date(from: value), formatter.string(from: start) == value,
              let end = calendar.date(byAdding: .day, value: 1, to: start) else {
            throw PhotoLibrarySyncError.invalidArguments
        }
        return (start, end)
    }

    static func availableBytes(_ url: URL) -> Int64? {
        var info = statfs()
        guard statfs(url.path, &info) == 0 else { return nil }
        return Int64(info.f_bavail) * Int64(info.f_bsize)
    }

    static func isDiskFull(_ error: Error) -> Bool {
        if case PhotoKitAssetMaterializerError.diskReserveReached = error { return true }
        var current: NSError? = error as NSError
        while let item = current {
            if item.domain == NSPOSIXErrorDomain, item.code == Int(ENOSPC) { return true }
            if item.domain == NSCocoaErrorDomain, item.code == NSFileWriteOutOfSpaceError { return true }
            current = item.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return false
    }
}

/// Free space during one copy. Written data can reach the disk later than the write call,
/// so the bytes written so far are also subtracted from what was free at the start.
private final class CopySpace: @unchecked Sendable {
    private let lock = NSLock()
    private let reserve: Int64
    private let free: @Sendable () -> Int64?
    private var initial: Int64?
    private var written: Int64 = 0

    init(reserve: Int64, free: @escaping @Sendable () -> Int64?) {
        self.reserve = reserve
        self.free = free
    }

    func require(_ bytes: Int64) throws {
        lock.lock()
        defer { lock.unlock() }
        try check(bytes)
    }

    func take(_ bytes: Int64) throws {
        lock.lock()
        defer { lock.unlock() }
        try check(bytes)
        written += bytes
    }

    func requireReserve(_ bytes: Int64) throws {
        guard let now = free(), now >= bytes else { throw PhotoKitAssetMaterializerError.diskReserveReached }
    }

    private func check(_ bytes: Int64) throws {
        guard let now = free() else { throw PhotoKitAssetMaterializerError.diskReserveReached }
        let start = initial ?? now
        initial = start
        guard min(now, start - written) - bytes >= reserve else {
            throw PhotoKitAssetMaterializerError.diskReserveReached
        }
    }
}
