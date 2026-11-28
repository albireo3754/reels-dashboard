import Darwin
import Foundation
import PhotosIndexCommand

/// Drive hydration has its own root and never asks PhotoKit for authorization.
final class ICloudDownloadService: @unchecked Sendable {
    private let root: URL
    private let lock = NSLock()
    private let fileInfo: (String) throws -> stat
    private let readStatus: (URL, stat) throws -> Status
    private let startDownload: (URL) throws -> Void

    init(root: URL, fileInfo: @escaping (String) throws -> stat = ICloudDownloadService.localInfo,
         readStatus: @escaping (URL, stat) throws -> Status = ICloudDownloadService.localStatus,
         startDownload: @escaping (URL) throws -> Void = FileManager.default.startDownloadingUbiquitousItem(at:)) {
        self.root = root
        self.fileInfo = fileInfo
        self.readStatus = readStatus
        self.startDownload = startDownload
    }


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
    enum Failure: String, Error {
        case invalidPath = "UNSAFE_PATH"
        case unsupportedItem = "UNSUPPORTED_ITEM"
        case sourceChanged = "SOURCE_CHANGED"
        case invalidArguments = "INVALID_ARGUMENTS"
    }
    static func localInfo(_ path: String) throws -> stat {
        var info = stat()
        guard lstat(path, &info) == 0 else { throw Failure.invalidPath }
        return info
    }


    static func localStatus(_ file: URL, _ info: stat) throws -> Status {
        var url = file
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
        return Status(directory: info.st_mode & S_IFMT == S_IFDIR, package: values.isPackage == true,
            ubiquitous: values.isUbiquitousItem == true, dataless: info.st_flags & UInt32(SF_DATALESS) != 0,
            downloading: values.ubiquitousItemIsDownloading == true, requested: values.ubiquitousItemDownloadRequested == true,
            currency: currency, downloadError: values.ubiquitousItemDownloadingError?.localizedDescription)
    }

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
        let url = URL(fileURLWithPath: path)
        if request.method == "icloud.volume.inspect" {
            guard Set(args.keys) == ["path"] else { throw Failure.invalidArguments }
            let info = try fileInfo(path)
            guard info.st_mode & S_IFMT != S_IFLNK, let resolved = realpath(path, nil) else { throw Failure.invalidPath }
            defer { free(resolved) }
            guard String(cString: resolved) == path else { throw Failure.invalidPath }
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
        let info = try fileInfo(path)
        let directory = info.st_mode & S_IFMT == S_IFDIR
        guard directory || info.st_mode & S_IFMT == S_IFREG else { throw Failure.unsupportedItem }
        let status = try readStatus(url, info)
        if request.method == "icloud.download.request" {
            guard Set(args.keys) == ["path", "dev", "ino", "size", "parentDev", "parentIno"], !directory, status.ubiquitous else { throw Failure.invalidArguments }
            if status.dataless && !status.downloading && status.downloadError == nil {
                let current = try fileInfo(path)
                var parent = stat()
                guard url.standardizedFileURL.path == url.resolvingSymlinksInPath().standardizedFileURL.path,
                      current.st_mode & S_IFMT == S_IFREG,
                      args["size"] == String(current.st_size),
                      lstat(url.deletingLastPathComponent().path, &parent) == 0,
                      args["parentDev"] == String(parent.st_dev), args["parentIno"] == String(parent.st_ino)
                else { throw Failure.sourceChanged }
                guard current.st_flags & UInt32(SF_DATALESS) != 0 else {
                    return try .success(id: request.id, payload: status)
                }
                guard args["dev"] == String(current.st_dev), args["ino"] == String(current.st_ino)
                else { throw Failure.sourceChanged }
                try startDownload(url)
            }
        } else if request.method != "icloud.download.inspect" || Set(args.keys) != ["path"] { throw Failure.invalidArguments }
        return try .success(id: request.id, payload: status)
    }
}
