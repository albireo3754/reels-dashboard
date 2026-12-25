import CryptoKit
import Foundation
import Photos
import PhotosIndexCore
import PhotosIndexPhotos

public enum PhotoKitAssetMaterializerError: Error, Equatable {
    case requestTimedOut
    case outputCreationFailed
    /// Writing the next bytes would leave less free space than the caller keeps in reserve.
    case diskReserveReached
}

/// Called with the size of every chunk before it is written; throwing stops the copy.
public typealias MaterializeWriteGuard = @Sendable (_ incomingBytes: Int) throws -> Void

public final class PhotoKitAssetMaterializer: PhotoAssetMaterializing, PairedVideoMaterializing, @unchecked Sendable {
    private let fileWriter: any ExportWriting
    private let requestTimeout: TimeInterval
    private let beforeWrite: MaterializeWriteGuard?

    public init(
        fileWriter: any ExportWriting = FileManagerExportWriter(),
        requestTimeout: TimeInterval = 300,
        beforeWrite: MaterializeWriteGuard? = nil
    ) {
        self.beforeWrite = beforeWrite
        self.fileWriter = fileWriter
        self.requestTimeout = max(1, requestTimeout)
    }

    public func stage(asset: PhotoAsset, into stagingRoot: URL) throws -> StagedExportAsset {
        try ExportSupport.validateRoot(stagingRoot)
        try fileWriter.createDirectory(at: stagingRoot)

        let safeFilename = ExportSupport.safeFilename(for: asset)
        let stageURL = try ExportSupport.validatedChildURL(root: stagingRoot, childName: safeFilename)
        if fileWriter.fileExists(at: stageURL) {
            try fileWriter.removeItem(at: stageURL)
        }

        let phAsset = try fetchAsset(identifier: asset.localIdentifier)
        let resource = try resolvePrimaryResource(for: phAsset, mediaKind: asset.mediaKind)
        try write(resource: resource, to: stageURL)

        let bytes = try ExportSupport.byteCount(of: stageURL, fileWriter: fileWriter)
        let sha256 = try ExportSupport.sha256Hex(ofFile: stageURL, fileWriter: fileWriter)
        return StagedExportAsset(
            assetID: asset.id,
            mediaKind: asset.mediaKind,
            safeFilename: safeFilename,
            stagedURL: stageURL,
            bytes: bytes,
            sha256: sha256
        )
    }

    public func stagePairedVideo(asset: PhotoAsset, into stagingRoot: URL) throws -> URL? {
        guard asset.mediaKind == .photo else { return nil }
        try ExportSupport.validateRoot(stagingRoot)
        let phAsset = try fetchAsset(identifier: asset.localIdentifier)
        guard phAsset.mediaSubtypes.contains(.photoLive) else { return nil }
        // The original motion first; the edited one only when no original exists.
        let resources = PHAssetResource.assetResources(for: phAsset)
        guard let resource = resources.first(where: { $0.type == .pairedVideo })
            ?? resources.first(where: { $0.type == .fullSizePairedVideo }) else { return nil }
        let still = ExportSupport.safeFilename(for: asset)
        let stem = (still as NSString).deletingPathExtension
        let stageURL = try ExportSupport.validatedChildURL(
            root: stagingRoot, childName: "\(stem.isEmpty ? asset.id : stem)-live.mov"
        )
        if fileWriter.fileExists(at: stageURL) {
            try fileWriter.removeItem(at: stageURL)
        }
        try write(resource: resource, to: stageURL)
        return stageURL
    }

    private func fetchAsset(identifier: String) throws -> PHAsset {
        let result = PHAsset.fetchAssets(withLocalIdentifiers: [identifier], options: nil)
        guard let asset = result.firstObject else {
            throw CocoaError(.fileNoSuchFile)
        }
        return asset
    }

    private func resolvePrimaryResource(for asset: PHAsset, mediaKind: MediaKind) throws -> PHAssetResource {
        let resources = PHAssetResource.assetResources(for: asset)
        let preferredTypes: [PHAssetResourceType]
        switch mediaKind {
        case .video:
            preferredTypes = [.video, .pairedVideo, .fullSizeVideo]
        case .photo:
            preferredTypes = [.photo, .fullSizePhoto]
        }
        if let selected = preferredTypes.lazy.compactMap({ kind in
            resources.first { $0.type == kind }
        }).first {
            return selected
        }
        guard let fallback = resources.first else {
            throw CocoaError(.fileReadNoSuchFile)
        }
        return fallback
    }

    private func write(resource: PHAssetResource, to destination: URL) throws {
        let options = PHAssetResourceRequestOptions()
        options.isNetworkAccessAllowed = true
        let semaphore = DispatchSemaphore(value: 0)
        guard FileManager.default.createFile(atPath: destination.path, contents: nil) else {
            throw PhotoKitAssetMaterializerError.outputCreationFailed
        }
        let fileHandle = try FileHandle(forWritingTo: destination)
        let state = ResourceWriteState(fileHandle: fileHandle, semaphore: semaphore, beforeWrite: beforeWrite)
        let manager = PHAssetResourceManager.default()
        let requestID = manager.requestData(
            for: resource,
            options: options
        ) { data in
            state.append(data)
        } completionHandler: { error in
            state.finish(error: error)
        }
        if semaphore.wait(timeout: .now() + requestTimeout) == .timedOut {
            manager.cancelDataRequest(requestID)
            state.finish(error: PhotoKitAssetMaterializerError.requestTimedOut)
        }
        if let error = state.error {
            // A failed write ends the wait early: stop the rest of the download too.
            manager.cancelDataRequest(requestID)
            throw error
        }
    }
}

final class ResourceWriteState: @unchecked Sendable {
    private let lock = NSLock()
    private let fileHandle: FileHandle
    private let semaphore: DispatchSemaphore
    private var finished = false
    private var storedError: Error?
    private let beforeWrite: MaterializeWriteGuard?

    init(fileHandle: FileHandle, semaphore: DispatchSemaphore, beforeWrite: MaterializeWriteGuard? = nil) {
        self.fileHandle = fileHandle
        self.semaphore = semaphore
        self.beforeWrite = beforeWrite
    }

    var error: Error? {
        lock.lock()
        defer { lock.unlock() }
        return storedError
    }

    func append(_ data: Data) {
        lock.lock()
        guard !finished, storedError == nil else {
            lock.unlock()
            return
        }
        do {
            try beforeWrite?(data.count)
            try fileHandle.write(contentsOf: data)
            lock.unlock()
        } catch {
            storedError = error
            lock.unlock()
            finish(error: error)
        }
    }

    func finish(error: Error?) {
        lock.lock()
        guard !finished else {
            lock.unlock()
            return
        }
        finished = true
        if storedError == nil {
            storedError = error
        }
        do {
            try fileHandle.close()
        } catch where storedError == nil {
            storedError = error
        } catch {}
        lock.unlock()
        semaphore.signal()
    }
}
