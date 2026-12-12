import Foundation

/// Drives only Edits' export and cover picker. Final publication uses FinalShare.
@MainActor struct PrepareInstagram<B: FinalShareBackend> {
    let backend: B
    let pid: Int32
    let validate: () throws -> Void

    private func failure(_ message: String) -> AXFailure { AXFailure("INSTAGRAM_PREPARE_FAILED", message) }

    /// Edits answers AX reads with kAXErrorCannotComplete (-25204) while it is busy, for example right
    /// after the full timeline read that precedes this step. Only reads are retried, within the step
    /// budget. A press is never repeated: every retry ends before `perform`.
    private func busy(_ error: Error) -> Bool {
        guard let failure = error as? AXFailure, failure.code == "AX_ACTION_FAILED" else { return false }
        return failure.details["axErrorCode"] == .number(-25204)
    }

    private func settled<T>(seconds: Double = 8, _ read: () throws -> T) async throws -> T {
        let budget = RequestBudget(seconds: seconds)
        while true {
            do { return try read() } catch let error where busy(error) && !budget.expired {
                try await Task.sleep(for: .milliseconds(200))
            }
        }
    }

    private func focusedWindow() throws -> B.Element {
        try validate()
        guard let w = try backend.finalShareWindow(pid: pid) else { throw failure("Edits window unavailable") }
        return w
    }

    private func matching(_ root: B.Element, _ predicate: (B.Element) throws -> Bool) throws -> [B.Element] {
        var found = [B.Element](), seen = Set<B.Element>()
        func visit(_ item: B.Element) throws {
            guard seen.insert(item).inserted else { return }
            guard seen.count <= 3500, backend.finalShareOwns(pid: pid, element: item) else {
                throw failure("Unexpected Edits accessibility tree")
            }
            if try predicate(item) { found.append(item) }
            let branch = try backend.children(item, limit: 3500)
            guard !branch.truncated else { throw failure("Incomplete Edits control list") }
            for child in branch.elements { try visit(child) }
        }
        try visit(root)
        return found
    }

    private func element(_ id: String, in window: B.Element) throws -> B.Element? {
        let hits = try matching(window) { try backend.preparationIdentifier($0) == id }
        if hits.count <= 1 { return hits.first }
        // The toolbar contains a wrapper with the same ID as its button.
        let leaves = try hits.filter { try backend.children($0, limit: 1).elements.isEmpty }
        guard hits.count == 2, leaves.count == 1, let leaf = leaves.first,
              let wrapper = hits.first(where: { $0 != leaf }),
              try backend.children(wrapper, limit: 4).elements.contains(leaf) else {
            throw failure("Ambiguous control: " + id)
        }
        return leaf
    }

    private func waitFor(_ id: String, seconds: Double = 8, in expected: B.Element? = nil) async throws -> B.Element {
        let budget = RequestBudget(seconds: seconds)
        repeat {
            do {
                let w = try focusedWindow()
                if expected == nil || expected == w, let node = try element(id, in: w) { return node }
            } catch let error where busy(error) && !budget.expired {}
            try await Task.sleep(for: .milliseconds(200))
        } while !budget.expired
        throw failure("Edits did not show " + id)
    }

    private func press(_ id: String, in expected: B.Element? = nil) async throws {
        let item = try await waitFor(id, in: expected)
        try await settled {
            try validate()
            let a = try backend.attributes(item)
            guard a.enabled, a.actions.contains(where: { $0.name == "AXPress" }) else { throw failure("Disabled control: " + id) }
            let window = try focusedWindow()
            guard expected == nil || expected == window, try element(id, in: window) == item else {
                throw failure("Window or control changed: " + id)
            }
        }
        try backend.perform(item, action: "AXPress")
    }

    private func editor(_ window: B.Element, witness: String) throws {
        guard try focusedWindow() == window, try backend.attributes(window).identifier == "editor",
              try element(witness, in: window) != nil else { throw failure("The reviewed Edits timeline is no longer active") }
    }

    func run(witness: String, cover: String?, account: String) async throws -> B.Element {
        let editorWindow = try await settled { try focusedWindow() }
        try await settled { try editor(editorWindow, witness: witness) }
        try await press("editor.resolution", in: editorWindow)
        for id in ["editor.resolution.HD", "editor.frameRate.30", "editor.dynamicRange.sdr"] {
            let item = try await waitFor(id, in: editorWindow)
            if try await settled({ try !backend.attributes(item).selected }) { try await press(id, in: editorWindow) }
            guard try await settled({ try backend.attributes(item).selected }) else { throw failure("Export setting did not apply: " + id) }
        }
        try backend.key(pid: pid, key: "escape")
        try await settled { try editor(editorWindow, witness: witness) }
        try await press("editor.export", in: editorWindow)
        _ = try await waitFor("export.shareToInstagram", seconds: 90, in: editorWindow)
        try await press("export.shareToInstagram", in: editorWindow)
        _ = try await waitFor("share.caption")
        let share = try await settled { try focusedWindow() }
        guard try await settled({ try backend.attributes(share).title }) == "Share to Instagram" else { throw failure("Unexpected share window") }
        let accountNodes = try matching(share) { item in
            let a = try backend.attributes(item)
            guard a.role == "AXStaticText" else { return false }
            return try [a.title, a.description, backend.value(item).string ?? ""].contains {
                $0.split(separator: " ").suffix(3).joined(separator: " ").lowercased() == "sharing as " + account.lowercased()
            }
        }
        guard accountNodes.count == 1, let audience = try element("share.audience", in: share),
              try backend.attributes(audience).description == "Audience, Everyone" else { throw failure("Unexpected account or audience") }
        try await press("share.editCover", in: share)
        if let cover {
            try await press("share.cover.import", in: share)
            _ = try await waitFor("open-panel")
            try backend.key(pid: pid, key: "go-to-folder")
            let field = try await waitFor("PathTextField")
            try backend.setValue(field, value: .string(cover))
            guard try backend.value(field).string == cover, try backend.focusedElement(pid: pid) == field else {
                throw failure("Cover path was not entered")
            }
            try backend.key(pid: pid, key: "return")
            let panel = try await waitFor("open-panel")
            let targetURL = URL(fileURLWithPath: cover).standardizedFileURL
            let selected = try matching(panel) { item in
                let a = try backend.attributes(item)
                guard a.selected, let raw = try backend.finalShareLink(item), let url = URL(string: raw) else { return false }
                return url.isFileURL && url.standardizedFileURL.path == targetURL.path
            }
            guard selected.count == 1 else { throw failure("The file picker did not select the requested cover") }
            try await press("OKButton")
        } else {
            let slider = try await waitFor("share.cover.frame", in: share)
            try backend.setValue(slider, value: .number(0))
            guard try backend.value(slider).number == 0 else { throw failure("The first cover frame could not be selected") }
        }
        try await press("share.cover.done", in: share)
        _ = try await waitFor("share.caption", in: share)
        return share
    }
}
