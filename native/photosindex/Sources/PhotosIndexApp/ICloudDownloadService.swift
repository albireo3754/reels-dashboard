import Darwin
import Foundation
import PhotosIndexCommand

/// Drive hydration has its own root and never asks PhotoKit for authorization.
final class ICloudDownloadService: @unchecked Sendable {
    private let root: URL
    private let lock = NSLock()
    init(root: URL) { self.root = root }

    struct Status: Codable {
        let directory, package, ubiquitous, dataless, downloading, requested: Bool
        let currency: String
        let downloadError: String?
    }
    struct Volume: Codable {
        let volume: String
        let local, ubiquitous: Bool
        let availableBytes: Int64?
    }
    enum Failure: Error { case invalidPath, unsupportedItem, sourceChanged, invalidArguments }

    func handle(_ request: CommandRequest) throws -> CommandResponse {
        // A disconnected caller does not cancel a blocked Foundation call.
        // Refuse a second one before it can consume another command-host slot.
        guard lock.try() else {
            return .failure(id: request.id, error: CommandFailure(code: "DOWNLOAD_BUSY", message: "Drive helper is still processing a request"))
        }
        defer { lock.unlock() }
        let args = request.arguments
        guard let path = args["path"], path.hasPrefix("/"), !path.contains("\0"),
              !path.split(separator: "/").contains(where: { $0 == ".." || $0 == "." }) else { throw Failure.invalidPath }
        var url = URL(fileURLWithPath: path)
        if request.method == "icloud.volume.inspect" {
            guard Set(args.keys) == ["path"] else { throw Failure.invalidArguments }
            let values = try url.resourceValues(forKeys: [.volumeUUIDStringKey, .volumeIsLocalKey,
                .volumeAvailableCapacityForImportantUsageKey, .isUbiquitousItemKey, .isAliasFileKey])
            guard values.isAliasFile != true else { throw Failure.unsupportedItem }
            let attributes = try FileManager.default.attributesOfFileSystem(forPath: path)
            let id = values.volumeUUIDString ?? String(describing: attributes[.systemNumber] ?? path)
            return try .success(id: request.id, payload: Volume(volume: id, local: values.volumeIsLocal == true,
                ubiquitous: values.isUbiquitousItem == true, availableBytes: values.volumeAvailableCapacityForImportantUsage))
        }

        var anchor = stat()
        guard lstat(root.path, &anchor) == 0, anchor.st_mode & S_IFMT == S_IFDIR else { throw Failure.invalidPath }
        let base = root.resolvingSymlinksInPath().standardizedFileURL.pathComponents
        let parts = url.standardizedFileURL.pathComponents
        guard parts.count > base.count, parts.starts(with: base),
              url.standardizedFileURL.path == url.resolvingSymlinksInPath().standardizedFileURL.path else { throw Failure.invalidPath }
        // Swift String equality compares canonically equivalent Unicode spellings.
        var info = stat()
        guard lstat(path, &info) == 0 else { throw Failure.invalidPath }
        let directory = info.st_mode & S_IFMT == S_IFDIR
        guard directory || info.st_mode & S_IFMT == S_IFREG else { throw Failure.unsupportedItem }
        url.removeAllCachedResourceValues()
        let values = try url.resourceValues(forKeys: [.isAliasFileKey, .isPackageKey, .isUbiquitousItemKey,
            .ubiquitousItemDownloadingStatusKey, .ubiquitousItemDownloadingErrorKey,
            .ubiquitousItemDownloadRequestedKey, .ubiquitousItemIsDownloadingKey])
        guard values.isAliasFile != true else { throw Failure.unsupportedItem }
        let currency: String
        switch values.ubiquitousItemDownloadingStatus {
        case .current: currency = "current"
        case .downloaded: currency = "stale"
        case .notDownloaded: currency = "remote"
        default: currency = "unknown"
        }
        let status = Status(directory: directory, package: values.isPackage == true,
            ubiquitous: values.isUbiquitousItem == true, dataless: info.st_flags & UInt32(SF_DATALESS) != 0,
            downloading: values.ubiquitousItemIsDownloading == true, requested: values.ubiquitousItemDownloadRequested == true,
            currency: currency, downloadError: values.ubiquitousItemDownloadingError?.localizedDescription)
        if request.method == "icloud.download.request" {
            guard Set(args.keys) == ["path", "dev", "ino", "size", "parentDev", "parentIno"], !directory, status.ubiquitous else { throw Failure.invalidArguments }
            if status.dataless && status.currency != "current" && status.currency != "stale" && !status.downloading && !status.requested && status.downloadError == nil {
                var current = stat()
                var parent = stat()
                guard url.standardizedFileURL.path == url.resolvingSymlinksInPath().standardizedFileURL.path,
                      lstat(path, &current) == 0, current.st_mode & S_IFMT == S_IFREG,
                      args["dev"] == String(current.st_dev), args["ino"] == String(current.st_ino),
                      args["size"] == String(current.st_size),
                      lstat(url.deletingLastPathComponent().path, &parent) == 0,
                      args["parentDev"] == String(parent.st_dev), args["parentIno"] == String(parent.st_ino)
                else { throw Failure.sourceChanged }
                guard current.st_flags & UInt32(SF_DATALESS) != 0 else {
                    return try .success(id: request.id, payload: status)
                }
                try FileManager.default.startDownloadingUbiquitousItem(at: url)
            }
        } else if request.method != "icloud.download.inspect" || Set(args.keys) != ["path"] { throw Failure.invalidArguments }
        return try .success(id: request.id, payload: status)
    }
}
