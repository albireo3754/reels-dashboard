import Darwin
import Foundation
import PhotosIndexCore
import PhotosIndexExport
import PhotosIndexPhotos

enum EditorSourceError: Error, Equatable {
    case videoRequired
    case unsafeDirectory
    case unsafeMaterializedFile
    case copyInProgress
}

/// Asset copies the daily sync is writing right now, shared by concurrent requests.
/// Leftovers of an interrupted copy are removed only under this lock.
final class SyncCopyRegistry: @unchecked Sendable {
    private let lock = NSLock()
    private var active: Set<String> = []

    func begin(_ assetID: String, cleaning sources: URL) throws {
        lock.lock()
        defer { lock.unlock() }
        guard active.insert(assetID).inserted else { throw EditorSourceError.copyInProgress }
        for name in (try? FileManager.default.contentsOfDirectory(atPath: sources.path)) ?? []
        where name.range(of: "^\\.sync-partial-ast_[0-9a-f]{16}$", options: .regularExpression) != nil {
            let owner = String(name.dropFirst(EditorSourceService.partialPrefix.count))
            guard owner == assetID || !active.contains(owner) else { continue }
            let leftover = sources.appendingPathComponent(name, isDirectory: true)
            guard EditorSourceService.isOwnedDirectory(leftover) else { continue }
            try? FileManager.default.removeItem(at: leftover)
        }
    }

    func end(_ assetID: String) {
        lock.lock()
        active.remove(assetID)
        lock.unlock()
    }
}

/// Copies one selected original into an app-owned cache. It has no deletion
/// dependency and never accepts a destination from a renderer request.
struct EditorSourceService: Sendable {
    static let partialPrefix = ".sync-partial-"
    static let finishedPrefix = "sync-"
    /// Hidden list of the file names a finished sync folder must still hold.
    static let manifestName = ".sync-files.json"
    private let supportRoot: URL
    private let materializer: any PhotoAssetMaterializing
    private let pairedVideo: (any PairedVideoMaterializing)?

    init(
        supportRoot: URL,
        materializer: any PhotoAssetMaterializing = PhotoKitAssetMaterializer(),
        pairedVideo: (any PairedVideoMaterializing)? = nil
    ) {
        self.supportRoot = supportRoot.standardizedFileURL
        self.materializer = materializer
        self.pairedVideo = pairedVideo ?? (materializer as? any PairedVideoMaterializing)
    }

    func materialize(asset: PhotoAsset) throws -> EditorMaterializationPayload {
        guard asset.mediaKind == .video else { throw EditorSourceError.videoRequired }
        let copied = try copy(asset: asset)
        return EditorMaterializationPayload(
            assetID: asset.id,
            sourcePath: copied.source.path,
            originalFilename: asset.publicFilename
        )
    }

    /// Photo or video copy for a bundle import. A Live Photo also copies its
    /// original motion video into the same private workspace.
    func materializeMedia(asset: PhotoAsset) throws -> MediaMaterializationPayload {
        let copied = try copy(asset: asset)
        return MediaMaterializationPayload(
            assetID: asset.id,
            mediaKind: asset.mediaKind,
            sourcePath: copied.source.path,
            pairedVideoPath: copied.paired?.path,
            originalFilename: asset.publicFilename
        )
    }

    /// The daily sync's copy: one folder per asset, named after its public ID and renamed into
    /// place only when complete. A finished folder is returned as it is, so an app that stopped
    /// before recording the copy never makes a second one. `beforeCopy` runs after leftovers were
    /// removed and no finished folder was found; `beforeCommit` once everything is on disk.
    func materializeForSync(
        asset: PhotoAsset, registry: SyncCopyRegistry,
        beforeCopy: () throws -> Void = {}, beforeCommit: () throws -> Void = {}
    ) throws -> MediaMaterializationPayload {
        guard asset.id.range(of: "^ast_[0-9a-f]{16}$", options: .regularExpression) != nil else {
            throw EditorSourceError.unsafeDirectory
        }
        let sources = try sourcesDirectory()
        try registry.begin(asset.id, cleaning: sources)
        defer { registry.end(asset.id) }
        let finished = sources.appendingPathComponent(Self.finishedPrefix + asset.id, isDirectory: true)
        if let existing = try finishedCopy(in: finished) {
            return payload(asset, existing)
        }
        try beforeCopy()
        let workspace = sources.appendingPathComponent(Self.partialPrefix + asset.id, isDirectory: true)
        guard mkdir(workspace.path, 0o700) == 0 else { throw EditorSourceError.unsafeDirectory }
        var completed = false
        defer {
            if !completed { try? FileManager.default.removeItem(at: workspace) }
        }
        let staged = try stage(asset: asset, into: workspace)
        let names = [staged.source, staged.paired].compactMap { $0?.lastPathComponent }
        let manifest = workspace.appendingPathComponent(Self.manifestName)
        try JSONEncoder().encode(names).write(to: manifest)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: manifest.path)
        for file in [staged.source, staged.paired, manifest].compactMap({ $0 }) {
            let handle = try FileHandle(forReadingFrom: file)
            defer { try? handle.close() }
            guard fsync(handle.fileDescriptor) == 0 else {
                throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
            }
        }
        try beforeCommit()
        guard rename(workspace.path, finished.path) == 0 else { throw EditorSourceError.unsafeDirectory }
        completed = true
        return payload(asset, (
            finished.appendingPathComponent(staged.source.lastPathComponent),
            staged.paired.map { finished.appendingPathComponent($0.lastPathComponent) }
        ))
    }

    private func payload(_ asset: PhotoAsset, _ copied: (source: URL, paired: URL?)) -> MediaMaterializationPayload {
        MediaMaterializationPayload(
            assetID: asset.id,
            mediaKind: asset.mediaKind,
            sourcePath: copied.source.path,
            pairedVideoPath: copied.paired?.path,
            originalFilename: asset.publicFilename
        )
    }

    private func finishedCopy(in folder: URL) throws -> (source: URL, paired: URL?)? {
        var info = stat()
        if lstat(folder.path, &info) != 0 {
            guard errno == ENOENT else { throw EditorSourceError.unsafeDirectory }
            return nil
        }
        guard Self.isOwnedDirectory(folder) else { throw EditorSourceError.unsafeDirectory }
        let names = try JSONDecoder().decode(
            [String].self, from: Data(contentsOf: folder.appendingPathComponent(Self.manifestName))
        )
        guard (1...2).contains(names.count) else { throw EditorSourceError.unsafeMaterializedFile }
        let files = try names.map { try privateFile(folder.appendingPathComponent($0), in: folder) }
        return (files[0], files.count == 2 ? files[1] : nil)
    }

    static func isOwnedDirectory(_ url: URL) -> Bool {
        var info = stat()
        return lstat(url.path, &info) == 0 && info.st_mode & S_IFMT == S_IFDIR && info.st_uid == getuid()
    }

    private func sourcesDirectory() throws -> URL {
        try privateDirectory(supportRoot)
        let sources = supportRoot.resolvingSymlinksInPath()
            .appendingPathComponent("editor-sources", isDirectory: true)
        try privateDirectory(sources)
        return sources
    }

    private func copy(asset: PhotoAsset) throws -> (source: URL, paired: URL?) {
        let sources = try sourcesDirectory()
        // A complete sync copy the app never got to record. An incomplete one is left alone
        // and the asset is copied afresh.
        let synced = sources.appendingPathComponent(Self.finishedPrefix + asset.id, isDirectory: true)
        if let existing = try? finishedCopy(in: synced) { return existing }
        let workspace = sources.appendingPathComponent(UUID().uuidString, isDirectory: true)
        guard mkdir(workspace.path, 0o700) == 0 else { throw EditorSourceError.unsafeDirectory }
        var completed = false
        defer {
            if !completed { try? FileManager.default.removeItem(at: workspace) }
        }
        let copied = try stage(asset: asset, into: workspace)
        completed = true
        return copied
    }

    private func stage(asset: PhotoAsset, into workspace: URL) throws -> (source: URL, paired: URL?) {
        let staged = try materializer.stage(asset: asset, into: workspace)
        guard staged.assetID == asset.id, staged.mediaKind == asset.mediaKind else {
            throw EditorSourceError.unsafeMaterializedFile
        }
        let output = try privateFile(staged.stagedURL, in: workspace)
        var paired: URL?
        if asset.mediaKind == .photo, let pairedVideo,
           let motion = try pairedVideo.stagePairedVideo(asset: asset, into: workspace) {
            let file = try privateFile(motion, in: workspace)
            guard file.path != output.path else { throw EditorSourceError.unsafeMaterializedFile }
            paired = file
        }
        return (output, paired)
    }

    private func privateFile(_ url: URL, in workspace: URL) throws -> URL {
        let output = url.standardizedFileURL
        guard output.deletingLastPathComponent().path == workspace.path else {
            throw EditorSourceError.unsafeMaterializedFile
        }
        var info = stat()
        guard lstat(output.path, &info) == 0,
              info.st_mode & S_IFMT == S_IFREG,
              info.st_uid == getuid(), info.st_size > 0,
              output.resolvingSymlinksInPath().path == output.path else {
            throw EditorSourceError.unsafeMaterializedFile
        }
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: output.path)
        return output
    }

    private func privateDirectory(_ directory: URL) throws {
        var info = stat()
        if lstat(directory.path, &info) != 0 {
            guard errno == ENOENT else { throw EditorSourceError.unsafeDirectory }
            try FileManager.default.createDirectory(
                at: directory, withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
        }
        guard lstat(directory.path, &info) == 0,
              info.st_mode & S_IFMT == S_IFDIR, info.st_uid == getuid() else {
            throw EditorSourceError.unsafeDirectory
        }
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
    }
}
