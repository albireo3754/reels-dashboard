import CryptoKit
import Foundation
import PhotosIndexCore

public enum PhotoAuthorizationStatus: String, Codable, Sendable {
    case notDetermined = "not-determined"
    case restricted
    case denied
    case authorized
    case limited
    case unknown
}

public struct PhotoMetadataInput: Sendable {
    public let localIdentifier: String
    public let capturedAt: Date?
    public let mediaKind: MediaKind
    public let durationSeconds: Double
    public let pixelWidth: Int
    public let pixelHeight: Int
    public let coordinate: GeoPoint?
    public let originalFilename: String?
    public let isScreenshot: Bool
    public let expectedBytes: Int64?

    public init(
        localIdentifier: String,
        capturedAt: Date?,
        mediaKind: MediaKind,
        durationSeconds: Double,
        pixelWidth: Int,
        pixelHeight: Int,
        coordinate: GeoPoint?,
        originalFilename: String?,
        isScreenshot: Bool = false,
        expectedBytes: Int64? = nil
    ) {
        self.localIdentifier = localIdentifier
        self.capturedAt = capturedAt
        self.mediaKind = mediaKind
        self.durationSeconds = durationSeconds
        self.pixelWidth = pixelWidth
        self.pixelHeight = pixelHeight
        self.coordinate = coordinate
        self.originalFilename = originalFilename
        self.isScreenshot = isScreenshot
        self.expectedBytes = expectedBytes
    }
}

public struct PhotoDeletionTarget: Codable, Equatable, Sendable {
    public let id: String
    public let localIdentifier: String

    public init(id: String, localIdentifier: String) {
        self.id = id
        self.localIdentifier = localIdentifier
    }
}

public struct PhotoAsset: Sendable {
    public let id: String
    public let localIdentifier: String
    public let capturedAt: Date?
    public let mediaKind: MediaKind
    public let durationSeconds: Double
    public let pixelWidth: Int
    public let pixelHeight: Int
    public let coordinate: GeoPoint?
    public let publicFilename: String?
    public let exactBytes: Int64?
    public let isScreenshot: Bool
    /// Size Photos reports for the files a copy would write; nil when unknown. An estimate only.
    public let expectedBytes: Int64?

    public var groupingAsset: GroupingAsset {
        GroupingAsset(id: id, capturedAt: capturedAt, coordinate: coordinate)
    }

    public var evidenceAsset: EvidenceAsset {
        EvidenceAsset(
            id: id,
            capturedAt: capturedAt,
            mediaKind: mediaKind,
            durationSeconds: durationSeconds,
            pixelWidth: pixelWidth,
            pixelHeight: pixelHeight,
            hasLocation: coordinate != nil,
            publicFilename: publicFilename
        )
    }

    public var deletionTarget: PhotoDeletionTarget {
        PhotoDeletionTarget(id: id, localIdentifier: localIdentifier)
    }
}

public enum PhotoAssetMapper {
    public static func publicID(for localIdentifier: String) -> String {
        let digest = SHA256.hash(data: Data(localIdentifier.utf8))
        return "ast_" + digest.prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    public static func map(_ input: PhotoMetadataInput) -> PhotoAsset {
        PhotoAsset(
            id: publicID(for: input.localIdentifier),
            localIdentifier: input.localIdentifier,
            capturedAt: input.capturedAt,
            mediaKind: input.mediaKind,
            durationSeconds: input.durationSeconds,
            pixelWidth: input.pixelWidth,
            pixelHeight: input.pixelHeight,
            coordinate: input.coordinate,
            publicFilename: safeFilename(input.originalFilename),
            exactBytes: nil,
            isScreenshot: input.isScreenshot,
            expectedBytes: input.expectedBytes
        )
    }

    private static func safeFilename(_ filename: String?) -> String? {
        guard let filename else { return nil }
        let pattern = #"^(IMG|DSC|VID|PXL)_[0-9A-Za-z_-]+\.[A-Za-z0-9]+$"#
        guard filename.range(of: pattern, options: .regularExpression) != nil else { return nil }
        return filename
    }
}

public protocol PhotoLibraryReading: Sendable {
    func authorizationStatus() -> PhotoAuthorizationStatus
    func requestAuthorization() async -> PhotoAuthorizationStatus
    func assets(from start: Date, to end: Date) throws -> [PhotoAsset]
    func searchAssets(from start: Date, to end: Date, center: GeoPoint?, radius: Double) throws -> (assets: [PhotoAsset], missingLocationCount: Int)
    /// Assets with `expectedBytes` filled in where Photos reports it.
    func scanAssets(from start: Date, to end: Date) throws -> [PhotoAsset]
    /// One asset by public ID, looked up again in Photos.
    func asset(id: String, from start: Date, to end: Date) throws -> PhotoAsset?
}

public extension PhotoLibraryReading {
    func scanAssets(from start: Date, to end: Date) throws -> [PhotoAsset] {
        try assets(from: start, to: end)
    }

    func asset(id: String, from start: Date, to end: Date) throws -> PhotoAsset? {
        try assets(from: start, to: end).first { $0.id == id }
    }

    func searchAssets(from start: Date, to end: Date, center: GeoPoint?, radius: Double) throws -> (assets: [PhotoAsset], missingLocationCount: Int) {
        let all = try assets(from: start, to: end)
        return (all.filter { asset in
            guard let center else { return true }
            return asset.coordinate.map { center.distanceMeters(to: $0) <= radius } ?? false
        }, all.filter { $0.coordinate == nil }.count)
    }
}

public protocol PhotoAssetDeleting: Sendable {
    func delete(targets: [PhotoDeletionTarget]) throws -> [String]
}
