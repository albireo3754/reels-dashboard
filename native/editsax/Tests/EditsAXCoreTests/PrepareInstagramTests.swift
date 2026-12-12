import Foundation
import Testing
@testable import EditsAXCore

@MainActor struct PrepareInstagramTests {
    @Test(arguments: ["Everyone", "Close Friends"])
    func exportToTheSameWindowWithoutPublishing(_ audience: String) async throws {
        let b = FakeBackend()
        b.add(3, parent: 2, identifier: "reviewed-clip")
        b.add(4, parent: 2, identifier: "editor.resolution")
        for (i, id) in ["editor.resolution.HD", "editor.frameRate.30", "editor.dynamicRange.sdr"].enumerated() {
            b.add(5+i, parent: 2, identifier: id, selected: true)
        }
        b.add(8, parent: 2, identifier: "editor.export")
        b.add(10, role: "AXWindow", title: "Share to Instagram")
        b.add(11, parent: 10, role: "AXStaticText", value: .string("0/2200 Sharing as demo"))
        b.add(12, parent: 10, identifier: "share.audience", description: "Audience, " + audience)
        b.add(13, parent: 10, identifier: "share.caption")
        b.add(14, parent: 10, identifier: "share.editCover")
        b.add(15, parent: 10, identifier: "share.cover.frame", settable: true)
        b.add(16, parent: 10, identifier: "share.cover.done")
        b.add(17, parent: 10, identifier: "share.shareButton")
        b.performHook = { [weak b] id, _ in
            guard let b else { return }
            if id == 8 { b.add(9, parent: 2, identifier: "export.shareToInstagram") }
            if id == 9 { b.shareWindow = 10 }
        }
        let prepare = PrepareInstagram(backend: b, pid: 42, validate: {})
        if audience == "Everyone" {
            #expect(try await prepare.run(witness: "reviewed-clip", cover: nil, account: "demo") == 10)
            #expect(b.values[15]?.number == 0)
        } else {
            await #expect(throws: AXFailure.self) {
                _ = try await prepare.run(witness: "reviewed-clip", cover: nil, account: "demo")
            }
        }
        #expect(!b.calls.contains(where: { $0.hasPrefix("perform:17") }))
    }

    private func editsFixture() -> FakeBackend {
        let b = FakeBackend()
        b.add(3, parent: 2, identifier: "reviewed-clip")
        b.add(4, parent: 2, identifier: "editor.resolution")
        for (i, id) in ["editor.resolution.HD", "editor.frameRate.30", "editor.dynamicRange.sdr"].enumerated() {
            b.add(5+i, parent: 2, identifier: id, selected: true)
        }
        b.add(8, parent: 2, identifier: "editor.export")
        b.add(10, role: "AXWindow", title: "Share to Instagram")
        b.add(11, parent: 10, role: "AXStaticText", value: .string("0/2200 Sharing as demo"))
        b.add(12, parent: 10, identifier: "share.audience", description: "Audience, Everyone")
        b.add(13, parent: 10, identifier: "share.caption")
        b.add(14, parent: 10, identifier: "share.editCover")
        b.add(15, parent: 10, identifier: "share.cover.frame", settable: true)
        b.add(16, parent: 10, identifier: "share.cover.done")
        b.add(17, parent: 10, identifier: "share.shareButton")
        b.performHook = { [weak b] id, _ in
            guard let b else { return }
            if id == 8 { b.add(9, parent: 2, identifier: "export.shareToInstagram") }
            if id == 9 { b.shareWindow = 10 }
        }
        return b
    }

    private func axRead(_ code: Int) -> AXFailure {
        AXFailure("AX_ACTION_FAILED", "AX read failed (\(code))",
                  details: ["axErrorCode": .number(Double(code)), "axAPI": .string("AXUIElementCopyAttributeValue")])
    }

    /// 2026-12-12: Edits returned -25204 on AXFocusedWindow right after the timeline read.
    @Test func busyEditsReadsAreRetriedWithoutRepeatingAPress() async throws {
        let b = editsFixture()
        b.shareWindowFailures = [axRead(-25204), axRead(-25204), axRead(-25204)]
        let prepare = PrepareInstagram(backend: b, pid: 42, validate: {})
        #expect(try await prepare.run(witness: "reviewed-clip", cover: nil, account: "demo") == 10)
        #expect(b.shareWindowFailures.isEmpty)
        for id in [4, 8, 9, 14, 16] { #expect(b.calls.filter { $0.hasPrefix("perform:\(id):") }.count == 1) }
        #expect(!b.calls.contains(where: { $0.hasPrefix("perform:17") }))
    }

    @Test(arguments: [-25200, -25205, -25211])
    func otherReadFailuresStopBeforeAnyPress(_ code: Int) async throws {
        let b = editsFixture()
        b.shareWindowFailures = [axRead(code)]
        let prepare = PrepareInstagram(backend: b, pid: 42, validate: {})
        await #expect(throws: AXFailure.self) {
            _ = try await prepare.run(witness: "reviewed-clip", cover: nil, account: "demo")
        }
        #expect(!b.calls.contains(where: { $0.hasPrefix("perform:") }))
    }

    @Test func sessionFailureDuringBusyRetryIsNotSwallowed() async throws {
        let b = editsFixture()
        b.shareWindowFailures = [axRead(-25204)]
        var checks = 0
        let prepare = PrepareInstagram(backend: b, pid: 42) {
            checks += 1
            if checks > 1 { throw AXFailure("FINAL_SHARE_SESSION_UNKNOWN", "synthetic") }
        }
        await #expect(throws: AXFailure("FINAL_SHARE_SESSION_UNKNOWN", "synthetic")) {
            _ = try await prepare.run(witness: "reviewed-clip", cover: nil, account: "demo")
        }
        #expect(!b.calls.contains(where: { $0.hasPrefix("perform:") }))
    }
}
