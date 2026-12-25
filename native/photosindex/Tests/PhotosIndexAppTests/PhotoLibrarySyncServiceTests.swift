import Foundation
import XCTest
import PhotosIndexCommand
import PhotosIndexCore
import PhotosIndexExport
import PhotosIndexPhotos
@testable import PhotosIndexApp

final class PhotoLibrarySyncServiceTests: XCTestCase {
    private let gigabyte: Int64 = 1_000_000_000

    func testScanAndCopyLeaveTheCurrentDateIndexAlone() throws {
        let f = try makeFixture()
        let before = try f.router.handle(CommandRequest(method: "sync", arguments: ["date": "2026-08-15"]))
            .decodePayload(IndexSyncPayload.self).indexRunID
        let scan = try f.router.handle(CommandRequest(method: "library.scan", arguments: ["date": "2026-08-16"]))
            .decodePayload(LibraryScanPayload.self)
        XCTAssertEqual(scan.assets.map(\.id), [f.video.id, f.photo.id, f.screenshot.id])
        XCTAssertEqual(scan.assets.map(\.isScreenshot), [false, false, true])
        XCTAssertEqual(scan.assets[0].expectedBytes, 30)
        XCTAssertEqual(scan.groups.count, 1)
        XCTAssertFalse(String(decoding: try CanonicalJSON.encode(scan), as: UTF8.self).contains("PRIVATE"))
        XCTAssertTrue(f.router.handle(copy(f.video)).ok)
        let groups = try f.router.handle(CommandRequest(method: "groups.list", arguments: ["date": "2026-08-15"]))
            .decodePayload(GroupsPayload.self)
        XCTAssertEqual(groups.indexRunID, before)
    }

    func testFinishedCopyIsReturnedInsteadOfCopiedAgain() throws {
        let f = try makeFixture()
        let first = try f.router.handle(copy(f.photo)).decodePayload(MediaMaterializationPayload.self)
        let again = try f.router.handle(copy(f.photo)).decodePayload(MediaMaterializationPayload.self)
        XCTAssertEqual(first, again)
        XCTAssertNotNil(first.pairedVideoPath)
        XCTAssertEqual(f.log.stages, 1)
        XCTAssertEqual(try folders(f), ["sync-" + f.photo.id])
    }

    func testCardImportFindsASyncCopyTheAppNeverRecorded() throws {
        let f = try makeFixture()
        let synced = try f.router.handle(copy(f.photo)).decodePayload(MediaMaterializationPayload.self)
        let card = EditorSourceService(supportRoot: f.support, materializer: ChunkMaterializer(log: f.log, chunks: 1) { _ in })
        XCTAssertEqual(try card.materializeMedia(asset: f.photo), synced)
        XCTAssertEqual(f.log.stages, 1)
        // A sync folder that lost its motion video is not passed off as complete.
        try FileManager.default.removeItem(atPath: try XCTUnwrap(synced.pairedVideoPath))
        let fresh = try card.materializeMedia(asset: f.photo)
        XCTAssertNotEqual(fresh.sourcePath, synced.sourcePath)
        XCTAssertNotNil(fresh.pairedVideoPath)
        XCTAssertEqual(f.log.stages, 2)
    }

    func testCopyStopsBeforeTheChunkThatWouldCrossTheReserve() throws {
        // Three 10-byte chunks of unknown total size: room for exactly two above the reserve.
        let floor = 20 * gigabyte + PhotoLibrarySyncService.headroomBytes
        let exact = try makeFixture(expected: nil, free: { written in floor + 20 - written })
        let stopped = exact.router.handle(copy(exact.video))
        XCTAssertEqual(stopped.error?.code, "disk-reserve")
        XCTAssertEqual(exact.log.bytes, 20)
        XCTAssertEqual(try folders(exact), [])
        let fits = try makeFixture(expected: nil, free: { written in floor + 30 - written })
        XCTAssertTrue(fits.router.handle(copy(fits.video)).ok)
        XCTAssertEqual(fits.log.bytes, 30)
        // The motion video counts too.
        let motion = try makeFixture(expected: nil, free: { written in floor + 39 - written })
        XCTAssertEqual(motion.router.handle(copy(motion.photo)).error?.code, "disk-reserve")
        XCTAssertEqual(motion.log.bytes, 30)
        XCTAssertEqual(try folders(motion), [])
        // Data the disk does not show as used yet is still counted.
        let late = try makeFixture(expected: nil, free: { _ in floor + 20 })
        XCTAssertEqual(late.router.handle(copy(late.video)).error?.code, "disk-reserve")
        XCTAssertEqual(late.log.bytes, 20)
        // A known size that cannot fit starts nothing.
        let known = try makeFixture(free: { _ in floor + 29 })
        XCTAssertEqual(known.router.handle(copy(known.video)).error?.code, "disk-reserve")
        XCTAssertEqual(known.log.stages, 0)
        // Unknown free space writes nothing.
        let unknown = try makeFixture(free: { _ in nil })
        XCTAssertEqual(unknown.router.handle(copy(unknown.video)).error?.code, "disk-reserve")
        XCTAssertEqual(unknown.log.bytes, 0)
    }

    func testBlocksAndTheFileListNeverCrossTheReserve() throws {
        // Each write takes a whole 4 KiB block, and the last one is followed by the file list.
        let reserve = 20 * gigabyte
        let blocks = try makeFixture(expected: nil, free: { written in
            reserve + PhotoLibrarySyncService.headroomBytes + 30 - written / 10 * 4096
        })
        _ = blocks.router.handle(copy(blocks.video))
        XCTAssertGreaterThan(reserve + PhotoLibrarySyncService.headroomBytes + 30 - blocks.log.bytes / 10 * 4096, reserve)
        // Something else filled the disk while the last chunk was written: nothing is committed.
        let filled = try makeFixture(expected: nil, free: { written in written < 30 ? 500 * 1_000_000_000 : reserve - 1 })
        XCTAssertEqual(filled.router.handle(copy(filled.video)).error?.code, "disk-reserve")
        XCTAssertEqual(try folders(filled), [])
    }

    func testAnInterruptedCopyIsClearedBeforeTheSpaceCheckAndAFinishedOneNeedsNoSpace() throws {
        let floor = 20 * gigabyte + PhotoLibrarySyncService.headroomBytes
        let box = PathBox()
        // 10 bytes free above the floor until the leftover is gone, then 40.
        let f = try makeFixture(free: { written in
            FileManager.default.fileExists(atPath: box.path) ? floor + 10 : floor + 40 - written
        })
        let leftover = f.support.appendingPathComponent("editor-sources/.sync-partial-" + f.video.id)
        box.path = leftover.path
        try FileManager.default.createDirectory(at: leftover, withIntermediateDirectories: true)
        XCTAssertTrue(f.router.handle(copy(f.video)).ok)
        box.path = "/"
        XCTAssertTrue(f.router.handle(copy(f.video)).ok, "a finished copy is returned with no room left")
        XCTAssertEqual(f.log.stages, 1)
    }

    func testLeftoverPartialFoldersAreRemovedButNothingElse() throws {
        let f = try makeFixture()
        let sources = f.support.appendingPathComponent("editor-sources", isDirectory: true)
        let outside = f.support.appendingPathComponent("outside", isDirectory: true)
        for folder in [sources.appendingPathComponent(".sync-partial-ast_00000000000000aa"),
                       sources.appendingPathComponent(".sync-partial-" + f.video.id),
                       sources.appendingPathComponent(".sync-partial-backup"),
                       sources.appendingPathComponent("card-import"), outside] {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try Data("x".utf8).write(to: folder.appendingPathComponent("file"))
        }
        try FileManager.default.createSymbolicLink(
            at: sources.appendingPathComponent(".sync-partial-ast_00000000000000bb"), withDestinationURL: outside)
        XCTAssertTrue(f.router.handle(copy(f.video)).ok)
        XCTAssertEqual(try folders(f), [".sync-partial-ast_00000000000000bb", ".sync-partial-backup", "card-import", "sync-" + f.video.id])
        XCTAssertTrue(FileManager.default.fileExists(atPath: outside.appendingPathComponent("file").path))
    }

    func testActivePartialFolderIsKeptAndTheSameAssetIsRefused() throws {
        let f = try makeFixture()
        let sources = f.support.appendingPathComponent("editor-sources", isDirectory: true)
        let active = sources.appendingPathComponent(".sync-partial-" + f.video.id)
        try FileManager.default.createDirectory(at: active, withIntermediateDirectories: true)
        let registry = SyncCopyRegistry()
        try FileManager.default.removeItem(at: active)
        try registry.begin(f.video.id, cleaning: sources)
        try FileManager.default.createDirectory(at: active, withIntermediateDirectories: true)
        XCTAssertThrowsError(try registry.begin(f.video.id, cleaning: sources))
        try registry.begin(f.photo.id, cleaning: sources)
        XCTAssertTrue(FileManager.default.fileExists(atPath: active.path))
    }

    func testRequiresPermissionAndKnownArguments() throws {
        let denied = try makeFixture(permission: "not-determined")
        XCTAssertEqual(denied.router.handle(CommandRequest(method: "library.scan", arguments: ["date": "2026-08-16"])).error?.code, "photos-permission-required")
        XCTAssertEqual(denied.router.handle(copy(denied.video)).error?.code, "photos-permission-required")
        let f = try makeFixture()
        XCTAssertFalse(f.router.handle(CommandRequest(method: "library.scan", arguments: ["date": "2026-02-30"])).ok)
        XCTAssertEqual(f.router.handle(CommandRequest(method: "library.materialize", arguments: ["date": "2026-08-15", "asset-id": f.video.id, "reserve-bytes": "0"])).error?.code, "asset-not-found")
        XCTAssertEqual(f.log.stages, 0)
    }

    // MARK: fixture

    private func copy(_ asset: PhotoAsset) -> CommandRequest {
        CommandRequest(method: "library.materialize", arguments: [
            "date": "2026-08-16", "asset-id": asset.id, "reserve-bytes": String(20 * gigabyte),
        ])
    }

    private func folders(_ f: SyncFixture) throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: f.support.appendingPathComponent("editor-sources").path).sorted()
    }

    private func makeFixture(
        permission: String = "authorized",
        expected: Int64? = 30,
        free: @escaping @Sendable (Int64) -> Int64? = { _ in 500 * 1_000_000_000 }
    ) throws -> SyncFixture {
        let support = FileManager.default.temporaryDirectory.resolvingSymlinksInPath()
            .appendingPathComponent("reels-sync-test-\(UUID().uuidString)", isDirectory: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: support) }
        let date = ISO8601DateFormatter().date(from: "2026-08-16T03:00:00Z")!
        func asset(_ id: String, _ kind: MediaKind, _ offset: TimeInterval, screenshot: Bool = false) -> PhotoAsset {
            PhotoAssetMapper.map(PhotoMetadataInput(
                localIdentifier: "PRIVATE-" + id, capturedAt: date.addingTimeInterval(offset), mediaKind: kind,
                durationSeconds: 0, pixelWidth: 1, pixelHeight: 1, coordinate: nil,
                originalFilename: kind == .video ? "IMG_1.MOV" : "IMG_2.HEIC",
                isScreenshot: screenshot, expectedBytes: expected
            ))
        }
        let video = asset("video", .video, 0), photo = asset("photo", .photo, 60)
        let screenshot = asset("screenshot", .photo, 120, screenshot: true)
        let library = SyncFakeLibrary(stored: [video, photo, screenshot])
        let log = CopyLog()
        let timezone = TimeZone(identifier: "Asia/Seoul")!
        let router = AppCommandRouter(
            runtime: IndexRuntime(library: library, timezone: timezone),
            permission: { permission }, requestAuthorization: { XCTFail("asked for permission"); return permission },
            librarySyncService: PhotoLibrarySyncService(
                library: library, supportRoot: support, timezone: timezone,
                makeMaterializer: { ChunkMaterializer(log: log, chunks: 3, beforeWrite: $0) },
                freeBytes: { _ in free(log.bytes) }
            )
        )
        return SyncFixture(support: support, video: video, photo: photo, screenshot: screenshot, router: router, log: log)
    }
}

private struct SyncFixture {
    let support: URL
    let video: PhotoAsset
    let photo: PhotoAsset
    let screenshot: PhotoAsset
    let router: AppCommandRouter
    let log: CopyLog
}

private struct SyncFakeLibrary: PhotoLibraryReading {
    let stored: [PhotoAsset]
    func authorizationStatus() -> PhotoAuthorizationStatus { .authorized }
    func requestAuthorization() async -> PhotoAuthorizationStatus { .authorized }
    func assets(from start: Date, to end: Date) throws -> [PhotoAsset] {
        stored.filter { $0.capturedAt! >= start && $0.capturedAt! < end }
    }
}

private final class PathBox: @unchecked Sendable {
    var path = ""
}

private final class CopyLog: @unchecked Sendable {
    var stages = 0
    var bytes: Int64 = 0
}

/// Writes 10-byte chunks and asks the guard before each, like the PhotoKit writer.
private struct ChunkMaterializer: PhotoAssetMaterializing, PairedVideoMaterializing {
    let log: CopyLog
    let chunks: Int
    let beforeWrite: MaterializeWriteGuard

    private func write(_ url: URL, chunks: Int) throws {
        var data = Data()
        for _ in 0..<chunks {
            try beforeWrite(10)
            data.append(Data(repeating: 1, count: 10))
            log.bytes += 10
            try data.write(to: url)
        }
    }

    func stage(asset: PhotoAsset, into stagingRoot: URL) throws -> StagedExportAsset {
        log.stages += 1
        let url = stagingRoot.appendingPathComponent(asset.publicFilename!)
        try write(url, chunks: chunks)
        return StagedExportAsset(assetID: asset.id, mediaKind: asset.mediaKind, safeFilename: url.lastPathComponent,
                                 stagedURL: url, bytes: Int64(chunks * 10), sha256: "fixture")
    }

    func stagePairedVideo(asset: PhotoAsset, into stagingRoot: URL) throws -> URL? {
        let url = stagingRoot.appendingPathComponent("IMG_2-live.mov")
        try write(url, chunks: 1)
        return url
    }
}
