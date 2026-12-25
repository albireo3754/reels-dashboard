import Foundation
import Photos
import PhotosIndexCore

public final class PhotoKitLibrary: PhotoLibraryReading, @unchecked Sendable {
    public init() {}

    public func authorizationStatus() -> PhotoAuthorizationStatus {
        Self.mapAuthorization(PHPhotoLibrary.authorizationStatus(for: .readWrite))
    }

    public func requestAuthorization() async -> PhotoAuthorizationStatus {
        await withCheckedContinuation { continuation in
            PHPhotoLibrary.requestAuthorization(for: .readWrite) { status in
                continuation.resume(returning: Self.mapAuthorization(status))
            }
        }
    }

    public func assets(from start: Date, to end: Date) throws -> [PhotoAsset] {
        try readAssets(from: start, to: end, center: nil, radius: 0, includeFilenames: true).assets
    }

    public func searchAssets(from start: Date, to end: Date, center: GeoPoint?, radius: Double) throws -> (assets: [PhotoAsset], missingLocationCount: Int) {
        try readAssets(from: start, to: end, center: center, radius: radius, includeFilenames: center != nil)
    }

    public func scanAssets(from start: Date, to end: Date) throws -> [PhotoAsset] {
        try readAssets(from: start, to: end, center: nil, radius: 0, includeFilenames: true, includeSizes: true).assets
    }

    public func asset(id: String, from start: Date, to end: Date) throws -> PhotoAsset? {
        try readAssets(from: start, to: end, center: nil, radius: 0, includeFilenames: true, includeSizes: true, onlyID: id).assets.first
    }

    private func readAssets(
        from start: Date, to end: Date, center: GeoPoint?, radius: Double, includeFilenames: Bool,
        includeSizes: Bool = false, onlyID: String? = nil
    ) throws -> (assets: [PhotoAsset], missingLocationCount: Int) {
        let options = PHFetchOptions()
        options.predicate = NSPredicate(
            format: "creationDate >= %@ AND creationDate < %@",
            start as NSDate,
            end as NSDate
        )
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: true)]
        let result = PHAsset.fetchAssets(with: options)
        var output: [PhotoAsset] = []
        output.reserveCapacity(result.count)
        var missingLocationCount = 0
        result.enumerateObjects { asset, _, _ in
            guard !asset.isHidden, let mediaKind = Self.mediaKind(asset.mediaType) else { return }
            if let onlyID, PhotoAssetMapper.publicID(for: asset.localIdentifier) != onlyID { return }
            let coordinate = asset.location.map {
                GeoPoint(latitude: $0.coordinate.latitude, longitude: $0.coordinate.longitude)
            }
            if coordinate == nil { missingLocationCount += 1 }
            if let center {
                guard let coordinate, center.distanceMeters(to: coordinate) <= radius else { return }
            }
            // Resource lookup is expensive; do it only for geographic candidates.
            let resources = includeFilenames ? PHAssetResource.assetResources(for: asset) : []
            output.append(
                PhotoAssetMapper.map(
                    PhotoMetadataInput(
                        localIdentifier: asset.localIdentifier,
                        capturedAt: asset.creationDate,
                        mediaKind: mediaKind,
                        durationSeconds: asset.duration,
                        pixelWidth: asset.pixelWidth,
                        pixelHeight: asset.pixelHeight,
                        coordinate: coordinate,
                        originalFilename: resources.first?.originalFilename,
                        isScreenshot: asset.mediaSubtypes.contains(.photoScreenshot),
                        expectedBytes: includeSizes ? Self.expectedBytes(resources, mediaKind: mediaKind) : nil
                    )
                )
            )
        }
        return (output, missingLocationCount)
    }

    /// Bytes of the original plus a Live Photo's motion video. PhotoKit has no public size
    /// property, so an unavailable value stays nil and the copy relies on its write guard.
    private static func expectedBytes(_ resources: [PHAssetResource], mediaKind: MediaKind) -> Int64? {
        let kinds: [PHAssetResourceType] = mediaKind == .video ? [.video] : [.photo, .pairedVideo]
        let key = "fileSize"
        var total: Int64 = 0
        for resource in resources where kinds.contains(resource.type) {
            guard resource.responds(to: NSSelectorFromString(key)),
                  let size = (resource.value(forKey: key) as? NSNumber)?.int64Value, size > 0 else { return nil }
            total += size
        }
        return total > 0 ? total : nil
    }

    private static func mediaKind(_ type: PHAssetMediaType) -> MediaKind? {
        switch type {
        case .image: .photo
        case .video: .video
        default: nil
        }
    }

    private static func mapAuthorization(_ status: PHAuthorizationStatus) -> PhotoAuthorizationStatus {
        switch status {
        case .notDetermined: .notDetermined
        case .restricted: .restricted
        case .denied: .denied
        case .authorized: .authorized
        case .limited: .limited
        @unknown default: .unknown
        }
    }
}
