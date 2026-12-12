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
}
