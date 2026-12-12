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

    struct Prepared {
        let window: B.Element
        /// "file" when the requested image was imported, "first-frame" otherwise.
        let cover: String
        let coverFallbackReason: String?
    }

    private func coverFailure(_ message: String) -> AXFailure { AXFailure("INSTAGRAM_COVER_UNAVAILABLE", message) }

    /// The Open panel sheet is hosted by the system panel service, not by Edits.
    private func openPanel(in share: B.Element) throws -> B.Element? {
        var found: [B.Element] = []
        for child in try backend.children(share, limit: 64).elements where backend.finalSharePanelOwns(pid: pid, element: child) {
            if try backend.preparationRole(child) == "AXSheet", try backend.preparationIdentifier(child) == "open-panel" { found.append(child) }
        }
        guard found.count <= 1 else { throw coverFailure("More than one file chooser is open") }
        return found.first
    }

    private struct Entry { let list: B.Element; let item: B.Element; let path: String }

    /// Every item of every column list in the chooser, with the real path behind its AXURL.
    private func columnEntries(_ panel: B.Element) throws -> [Entry] {
        var entries: [Entry] = [], seen = Set<B.Element>()
        func visit(_ node: B.Element, depth: Int) throws {
            guard depth < 40, seen.insert(node).inserted else { return }
            guard seen.count <= 6000, backend.finalSharePanelOwns(pid: pid, element: node) else {
                throw coverFailure("Unexpected file chooser tree")
            }
            let branch = try backend.children(node, limit: 2000)
            guard !branch.truncated else { throw coverFailure("Incomplete file chooser list") }
            if try backend.preparationRole(node) == "AXList" {
                for item in branch.elements {
                    let fields = try backend.children(item, limit: 8).elements.filter { try backend.preparationRole($0) == "AXTextField" }
                    if fields.count == 1, let path = try backend.finalShareFilePath(fields[0]) {
                        entries.append(Entry(list: node, item: item, path: path))
                    }
                }
                return
            }
            for child in branch.elements { try visit(child, depth: depth + 1) }
        }
        try visit(panel, depth: 0)
        return entries
    }

    private func panelButton(_ id: String, in panel: B.Element) throws -> B.Element {
        var hits: [B.Element] = []
        func visit(_ node: B.Element, depth: Int) throws {
            guard depth < 12, backend.finalSharePanelOwns(pid: pid, element: node) else { return }
            if try backend.preparationRole(node) == "AXButton", try backend.preparationIdentifier(node) == id { hits.append(node) }
            for child in try backend.children(node, limit: 2000).elements { try visit(child, depth: depth + 1) }
        }
        try visit(panel, depth: 0)
        guard hits.count == 1, let button = hits.first else { throw coverFailure("File chooser button missing: " + id) }
        let a = try backend.attributes(button)
        guard a.enabled, a.actions.contains(where: { $0.name == "AXPress" }) else { throw coverFailure("File chooser button disabled: " + id) }
        return button
    }

    private func closedPanel(_ share: B.Element) async throws {
        let budget = RequestBudget(seconds: 10)
        while try await settled({ try openPanel(in: share) }) != nil {
            guard !budget.expired else { throw failure("The file chooser did not close") }
            try await Task.sleep(for: .milliseconds(200))
        }
    }

    /// Opens folders along the cover path inside the chooser and selects the file without keyboard input.
    /// Open is pressed only after the selected item's AXURL resolves to the requested file.
    private func importCover(_ cover: String, in share: B.Element) async throws {
        let target = URL(fileURLWithPath: cover).resolvingSymlinksInPath().standardizedFileURL.path
        let budget = RequestBudget(seconds: 25)
        var selections = 0
        while true {
            try validate()
            guard let panel = try await settled({ try openPanel(in: share) }) else { throw coverFailure("The file chooser is not open") }
            let entries = try await settled { try columnEntries(panel) }
            let hits = entries.filter { $0.path == target }
            if hits.count > 1 { throw coverFailure("The cover appears more than once in the file chooser") }
            if let hit = hits.first {
                if try await settled({ try backend.finalShareSelected(hit.list) }) == [hit.item] {
                    let open = try await settled { try panelButton("OKButton", in: panel) }
                    try validate()
                    // Re-read the selection right before Open.
                    let fresh = try await settled { try columnEntries(panel) }.filter { $0.path == target }
                    guard fresh.count == 1, try backend.finalShareSelected(fresh[0].list) == [fresh[0].item] else {
                        throw coverFailure("The cover selection changed before Open")
                    }
                    try backend.perform(open, action: "AXPress")
                    try await closedPanel(share)
                    return
                }
                guard selections < 16, !budget.expired else { throw coverFailure("The cover could not be selected") }
                try backend.finalShareSelect(hit.item, in: hit.list)
                selections += 1
            } else {
                let ancestors = entries.filter { target.hasPrefix($0.path.hasSuffix("/") ? $0.path : $0.path + "/") }
                guard let deepest = ancestors.max(by: { $0.path.count < $1.path.count }) else {
                    throw coverFailure("No folder on the cover path is visible in the file chooser")
                }
                guard selections < 16, !budget.expired else { throw coverFailure("The cover folder did not open") }
                if try await settled({ try backend.finalShareSelected(deepest.list) }) != [deepest.item] {
                    try backend.finalShareSelect(deepest.item, in: deepest.list)
                    selections += 1
                }
            }
            try await Task.sleep(for: .milliseconds(400))
        }
    }

    func run(witness: String, cover: String?, account: String, coverFallback: Bool = false) async throws -> Prepared {
        let editorWindow = try await settled { try focusedWindow() }
        try await settled { try editor(editorWindow, witness: witness) }
        if try await settled({ try element("editor.resolution.HD", in: editorWindow) == nil }) {
            try await press("editor.resolution", in: editorWindow)
        }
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
        var used = "first-frame"
        var fallbackReason: String?
        if let cover {
            try await press("share.cover.import", in: share)
            do {
                let budget = RequestBudget(seconds: 10)
                while try await settled({ try openPanel(in: share) }) == nil {
                    guard !budget.expired else { throw coverFailure("The file chooser did not open") }
                    try await Task.sleep(for: .milliseconds(200))
                }
                try await importCover(cover, in: share)
                used = "file"
            } catch let error as AXFailure where error.code == "INSTAGRAM_COVER_UNAVAILABLE" && coverFallback {
                // Only an explicit fallback request may continue with the first frame. Nothing is opened.
                if let panel = try await settled({ try openPanel(in: share) }) {
                    try backend.perform(try await settled { try panelButton("CancelButton", in: panel) }, action: "AXPress")
                    try await closedPanel(share)
                }
                fallbackReason = error.message
            }
        }
        if used == "first-frame" {
            let slider = try await waitFor("share.cover.frame", in: share)
            try backend.setValue(slider, value: .number(0))
            guard try await settled({ try backend.value(slider).number }) == 0 else { throw failure("The first cover frame could not be selected") }
        }
        try await press("share.cover.done", in: share)
        _ = try await waitFor("share.caption", in: share)
        return Prepared(window: share, cover: used, coverFallbackReason: fallbackReason)
    }
}
