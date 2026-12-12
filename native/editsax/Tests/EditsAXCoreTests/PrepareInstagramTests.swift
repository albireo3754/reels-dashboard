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
            #expect(try await prepare.run(witness: "reviewed-clip", cover: nil, account: "demo").window == 10)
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
        #expect(try await prepare.run(witness: "reviewed-clip", cover: nil, account: "demo").window == 10)
        #expect(b.shareWindowFailures.isEmpty)
        #expect(!b.calls.contains("perform:4:AXPress")) // The fixture already exposes the quality choices.
        for id in [8, 9, 14, 16] { #expect(b.calls.filter { $0.hasPrefix("perform:\(id):") }.count == 1) }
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

    /// The chooser lives in the system panel service: Edits-owned traversal must not enter it.
    private func coverFixture(decoyOnly: Bool = false) -> FakeBackend {
        let b = editsFixture()
        b.add(18, parent: 10, identifier: "share.cover.import")
        func panelNode(_ id: Int, parent: Int, role: String, identifier: String = "") {
            b.add(id, parent: parent, role: role, identifier: identifier)
            b.panelElements.insert(id); b.foreignShareElements.insert(id)
        }
        func file(_ group: Int, in list: Int, path: String) {
            panelNode(group, parent: list, role: "AXGroup")
            panelNode(group + 1, parent: group, role: "AXTextField")
            b.filePaths[group + 1] = path
        }
        let previous = b.performHook
        b.performHook = { [weak b] id, action in
            previous?(id, action)
            guard let b else { return }
            if id == 18 {
                panelNode(20, parent: 10, role: "AXSheet", identifier: "open-panel")
                panelNode(21, parent: 20, role: "AXList")
                if !decoyOnly { file(22, in: 21, path: "/FixtureRoot/a") }
                file(24, in: 21, path: "/FixtureRoot/other/cover.png")
                panelNode(30, parent: 20, role: "AXButton", identifier: "OKButton")
                panelNode(31, parent: 20, role: "AXButton", identifier: "CancelButton")
            }
            if id == 30 || id == 31 { b.edges[10]?.removeAll { $0 == 20 } }
        }
        b.selectHook = { [weak b] item, _ in
            guard let b, item == 22, b.metadata[26] == nil else { return }
            panelNode(26, parent: 20, role: "AXList")
            file(27, in: 26, path: "/FixtureRoot/a/cover.png")
        }
        return b
    }

    @Test func importsTheVerifiedCoverWithoutKeyboardInput() async throws {
        let b = coverFixture()
        // AppKit can refuse AXDescription on a file-name cell that still exposes its role and file URL.
        b.attributeFailures[23] = AXFailure("AX_ACTION_FAILED", "AXDescription unavailable")
        let prepare = PrepareInstagram(backend: b, pid: 42, validate: {})
        let result = try await prepare.run(witness: "reviewed-clip", cover: "/FixtureRoot/a/cover.png", account: "demo")
        #expect(result.window == 10 && result.cover == "file" && result.coverFallbackReason == nil)
        #expect(b.calls.contains("select:22") && b.calls.contains("select:27"))
        #expect(b.calls.filter { $0.hasPrefix("perform:30:") }.count == 1)
        #expect(!b.calls.contains(where: { $0.hasPrefix("perform:31:") || $0.hasPrefix("perform:17:") || $0.hasSuffix(":go-to-folder") }))
        #expect(b.values[15] == nil || b.values[15] == .null)
    }

    @Test func resumesOnlyTheNamedExportWithoutClosingOrDispatching() async throws {
        let b = editsFixture()
        b.add(40, parent: 2, role: "AXStaticText", identifier: "editor.title", value: .string("Fixture"))
        b.add(9, parent: 2, identifier: "export.shareToInstagram")
        b.edges[1, default: []].append(10)
        b.shareWindow = 10
        let prepare = PrepareInstagram(backend: b, pid: 42, validate: {})
        await #expect(throws: AXFailure.self) { _ = try await prepare.resume(title: "Other", account: "demo", cover: nil) }
        #expect(b.calls.isEmpty)
        let ready = try await prepare.resume(title: "Fixture", account: "demo", cover: nil)
        #expect(ready.window == 10 && ready.cover == "first-frame")
        #expect(!b.calls.contains(where: { $0.hasPrefix("perform:8:") || $0.hasPrefix("perform:17:") }))
    }

    @Test func aSameNamedFileElsewhereIsNeverOpened() async throws {
        let b = coverFixture(decoyOnly: true)
        let prepare = PrepareInstagram(backend: b, pid: 42, validate: {})
        await #expect(throws: AXFailure.self) {
            _ = try await prepare.run(witness: "reviewed-clip", cover: "/FixtureRoot/a/cover.png", account: "demo")
        }
        #expect(!b.calls.contains(where: { $0.hasPrefix("perform:30:") || $0.hasPrefix("select:") || $0.hasPrefix("perform:17:") }))
    }

    @Test func explicitFallbackCancelsTheChooserAndUsesTheFirstFrame() async throws {
        let b = coverFixture(decoyOnly: true)
        let prepare = PrepareInstagram(backend: b, pid: 42, validate: {})
        let result = try await prepare.run(witness: "reviewed-clip", cover: "/FixtureRoot/a/cover.png", account: "demo", coverFallback: true)
        #expect(result.cover == "first-frame")
        #expect(result.coverFallbackReason?.isEmpty == false)
        #expect(b.calls.filter { $0.hasPrefix("perform:31:") }.count == 1)
        #expect(!b.calls.contains(where: { $0.hasPrefix("perform:30:") || $0.hasPrefix("perform:17:") }))
        #expect(b.values[15]?.number == 0)
    }
}
