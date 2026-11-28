import Foundation
import PhotosIndexCommand
import PhotosIndexPhotos
import XCTest
@testable import PhotosIndexApp

final class ICloudDownloadCommandTests: XCTestCase {
    func testDriveCommandsUseOnlyNamedDescendantsWithoutPhotosAuthorization() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: root) }
        let file = root.appendingPathComponent("합성 원본.mov".decomposedStringWithCanonicalMapping)
        try Data("fixture".utf8).write(to: file)
        let router = AppCommandRouter(runtime: IndexRuntime(library: EmptyLibrary(), timezone: .gmt),
            permission: { XCTFail("Drive commands do not query Photos"); return "denied" },
            requestAuthorization: { XCTFail("Unexpected authorization"); return "denied" }, cloudDocsRoot: root)
        func call(_ method: String, _ path: String) -> CommandResponse {
            router.handle(CommandRequest(method: method, arguments: ["path": path]))
        }
        let status = try call("icloud.download.inspect", file.path.precomposedStringWithCanonicalMapping)
            .decodePayload(ICloudDownloadService.Status.self)
        XCTAssertFalse(status.directory)
        XCTAssertFalse(status.ubiquitous)
        XCTAssertEqual(call("icloud.download.request", file.path).error?.code, "INVALID_ARGUMENTS")
        XCTAssertFalse(call("icloud.download.inspect", root.path).ok)
        XCTAssertFalse(call("icloud.download.inspect", root.deletingLastPathComponent().path).ok)
        let link = root.appendingPathComponent("link")
        try fm.createSymbolicLink(at: link, withDestinationURL: file)
        XCTAssertEqual(call("icloud.download.inspect", link.path).error?.code, "UNSAFE_PATH")
        XCTAssertEqual(call("icloud.volume.inspect", link.path).error?.code, "UNSAFE_PATH")
        try URL.writeBookmarkData(file.bookmarkData(options: .suitableForBookmarkFile), to: root.appendingPathComponent("alias"))
        XCTAssertEqual(call("icloud.download.inspect", root.appendingPathComponent("alias").path).error?.code, "UNSUPPORTED_ITEM")
        let canonicalRoot = try XCTUnwrap(realpath(root.path, nil))
        defer { free(canonicalRoot) }
        let volume = try call("icloud.volume.inspect", String(cString: canonicalRoot)).decodePayload(ICloudDownloadService.Volume.self)
        XCTAssertTrue(volume.local)
        XCTAssertFalse(volume.volume.isEmpty)
        XCTAssertEqual(try Data(contentsOf: file), Data("fixture".utf8))

        let aliasRoot = root.appendingPathComponent("root-link")
        try fm.createSymbolicLink(at: aliasRoot, withDestinationURL: root)
        let aliasService = ICloudDownloadService(root: aliasRoot)
        XCTAssertThrowsError(try aliasService.handle(CommandRequest(method: "icloud.download.inspect", arguments: ["path": file.path])))
    }
    func testRequestValidatesIdentityAndSerializesProviderActivation() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: root) }
        let file = root.appendingPathComponent("video")
        try Data("data".utf8).write(to: file)
        let info = try ICloudDownloadService.localInfo(file.path)
        let parent = try ICloudDownloadService.localInfo(root.path)
        let args = ["path": file.path, "dev": String(info.st_dev), "ino": String(info.st_ino),
                    "size": String(info.st_size), "parentDev": String(parent.st_dev), "parentIno": String(parent.st_ino)]
        var starts = 0
        var dataless = false
        let entered = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        let finished = DispatchSemaphore(value: 0)
        let service = ICloudDownloadService(root: root, fileInfo: { path in
            var item = try ICloudDownloadService.localInfo(path)
            if dataless { item.st_flags |= UInt32(SF_DATALESS) }
            return item
        }, readStatus: { _, _ in
            .init(directory: false, package: false, ubiquitous: true, dataless: true, downloading: false,
                  requested: true, currency: "current", downloadError: nil)
        }, startDownload: { _ in
            starts += 1
            entered.signal()
            XCTAssertEqual(release.wait(timeout: .now() + 5), .success)
        })
        func request(_ fields: [String: String]) throws -> CommandResponse {
            try service.handle(CommandRequest(method: "icloud.download.request", arguments: fields))
        }
        var replaced = args
        replaced["ino"] = "-1"
        XCTAssertTrue(try request(replaced).ok)
        XCTAssertEqual(starts, 0, "resident at final kernel check")
        dataless = true
        for key in ["dev", "ino", "size", "parentDev", "parentIno"] {
            var wrong = args
            wrong[key] = "-1"
            XCTAssertThrowsError(try request(wrong)) { error in
                XCTAssertEqual(error as? ICloudDownloadService.Failure, .sourceChanged)
            }
        }
        DispatchQueue.global().async {
            defer { finished.signal() }
            do {
                let result = try service.handle(CommandRequest(method: "icloud.download.request", arguments: args))
                XCTAssertTrue(result.ok)
            } catch { XCTFail(String(describing: error)) }
        }
        XCTAssertEqual(entered.wait(timeout: .now() + 5), .success)
        let busy = try service.handle(CommandRequest(method: "icloud.download.inspect", arguments: ["path": file.path]))
        XCTAssertEqual(busy.error?.code, "DOWNLOAD_BUSY")
        release.signal()
        XCTAssertEqual(finished.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(starts, 1)
    }
}
private struct EmptyLibrary: PhotoLibraryReading {
    func authorizationStatus() -> PhotoAuthorizationStatus { .denied }
    func requestAuthorization() async -> PhotoAuthorizationStatus { .denied }
    func assets(from start: Date, to end: Date) throws -> [PhotoAsset] { [] }
}
