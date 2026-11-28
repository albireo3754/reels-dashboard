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
        XCTAssertFalse(call("icloud.download.request", file.path).ok)
        XCTAssertFalse(call("icloud.download.inspect", root.path).ok)
        XCTAssertFalse(call("icloud.download.inspect", root.deletingLastPathComponent().path).ok)
        let link = root.appendingPathComponent("link")
        try fm.createSymbolicLink(at: link, withDestinationURL: file)
        XCTAssertFalse(call("icloud.download.inspect", link.path).ok)
        let volume = try call("icloud.volume.inspect", root.path).decodePayload(ICloudDownloadService.Volume.self)
        XCTAssertTrue(volume.local)
        XCTAssertFalse(volume.volume.isEmpty)
        XCTAssertEqual(try Data(contentsOf: file), Data("fixture".utf8))

        let aliasRoot = root.appendingPathComponent("root-link")
        try fm.createSymbolicLink(at: aliasRoot, withDestinationURL: root)
        let aliasService = ICloudDownloadService(root: aliasRoot)
        XCTAssertThrowsError(try aliasService.handle(CommandRequest(method: "icloud.download.inspect", arguments: ["path": file.path])))
    }
}
private struct EmptyLibrary: PhotoLibraryReading {
    func authorizationStatus() -> PhotoAuthorizationStatus { .denied }
    func requestAuthorization() async -> PhotoAuthorizationStatus { .denied }
    func assets(from start: Date, to end: Date) throws -> [PhotoAsset] { [] }
}
