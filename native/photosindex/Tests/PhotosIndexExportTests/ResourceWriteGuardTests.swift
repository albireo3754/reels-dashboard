import Foundation
import XCTest
@testable import PhotosIndexExport

final class ResourceWriteGuardTests: XCTestCase {
    func testRefusedChunkIsNeverWrittenAndEndsTheWait() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("reels-guard-\(UUID().uuidString)")
        XCTAssertTrue(FileManager.default.createFile(atPath: url.path, contents: nil))
        defer { try? FileManager.default.removeItem(at: url) }
        let done = DispatchSemaphore(value: 0)
        let state = ResourceWriteState(fileHandle: try FileHandle(forWritingTo: url), semaphore: done) { incoming in
            if incoming > 4 { throw PhotoKitAssetMaterializerError.diskReserveReached }
        }
        state.append(Data("1234".utf8))
        state.append(Data("too large".utf8))
        XCTAssertEqual(done.wait(timeout: .now()), .success)
        state.append(Data("late".utf8))
        state.finish(error: nil)
        XCTAssertEqual(try Data(contentsOf: url), Data("1234".utf8))
        XCTAssertEqual(state.error as? PhotoKitAssetMaterializerError, .diskReserveReached)
    }
}
