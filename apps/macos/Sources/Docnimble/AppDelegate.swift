import AppKit
import UniformTypeIdentifiers

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private var controllers: [DocumentController] = []
    private var opened = false
    private let recent = NSMenu(title: "Open Recent")

    func applicationDidFinishLaunching(_ n: Notification) {
        NSApp.mainMenu = makeMenu()
        NSApp.activate(ignoringOtherApps: true)
        // a file named on the command line, else an empty window (File ▸ Open Recent has the last ones)
        DispatchQueue.main.async { [self] in
            if opened { return }
            let args = CommandLine.arguments.dropFirst().filter { !$0.hasPrefix("-") }
            if let path = args.first {
                open(URL(fileURLWithPath: (path as NSString).expandingTildeInPath), from: nil)
            } else {
                makeController().showWindow()
            }
        }
        Updates.checkInBackground()
        if let dir = ProcessInfo.processInfo.environment["DOCNIMBLE_TEST_SNAPSHOT"] {
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [self] in controllers.first?.snapshotForTest(to: URL(fileURLWithPath: dir)) }
        }
    }

    func application(_ sender: NSApplication, open urls: [URL]) {
        opened = true
        for u in urls { open(u, from: nil) }
    }

    /// Open a document: in its window when it is open, else in an empty window (`from`, or any), else a new one.
    func open(_ url: URL, from: DocumentController?) {
        if url.pathExtension.lowercased() == "docx" {
            // a Word document: a new LaTeX document made from it
            let c = [from].compactMap { $0 }.first(where: { $0.project == nil }) ?? controllers.first(where: { $0.project == nil }) ?? makeController()
            c.showWindow()
            c.convertWord(url)
            return
        }
        let main = Project.containing(url)
        let mainURL = main.root.appendingPathComponent(main.main).standardizedFileURL
        if let c = controllers.first(where: { $0.project?.mainURL.standardizedFileURL == mainURL }) {
            c.showWindow()
            return
        }
        let empty: DocumentController? = from?.project == nil ? from : controllers.first(where: { $0.project == nil })
        let c = empty ?? makeController()
        c.showWindow()
        c.open(url)
    }

    private func makeController() -> DocumentController {
        let c = DocumentController()
        c.onClose = { [weak self] closed in self?.controllers.removeAll { $0 === closed } }
        if let front = controllers.last?.window { c.window.setFrameTopLeftPoint(NSPoint(x: front.frame.minX + 26, y: front.frame.maxY - 26)) }
        controllers.append(c)
        return c
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        // ask each window with edits in turn
        var pending = controllers
        func next() {
            guard let c = pending.first else { NSApp.reply(toApplicationShouldTerminate: true); return }
            pending.removeFirst()
            c.confirmClose { ok in if ok { next() } else { NSApp.reply(toApplicationShouldTerminate: false) } }
        }
        if controllers.isEmpty { return .terminateNow }
        next()
        return .terminateLater
    }

    @objc func newDocument(_ sender: Any?) {
        let c = controllers.first(where: { $0.project == nil }) ?? makeController()
        c.showWindow()
        c.newDocument(sender)
    }

    @objc func openDocument(_ sender: Any?) {
        let p = NSOpenPanel()
        p.allowedContentTypes = [UTType(filenameExtension: "tex") ?? .plainText, UTType(filenameExtension: "docx") ?? .data, .folder]
        p.canChooseDirectories = true
        p.message = "Choose a .tex file (or a folder with one)."
        if p.runModal() == .OK, let u = p.url { open(u, from: nil) }
    }

    @objc func openRecent(_ item: NSMenuItem) { if let u = item.representedObject as? URL { open(u, from: nil) } }
    @objc func clearRecent(_ sender: Any?) { NSDocumentController.shared.clearRecentDocuments(nil) }
    @MainActor @objc func checkForUpdates(_ sender: Any?) { Updates.check(userInitiated: true) }
    @objc func showSettings(_ sender: Any?) { SettingsWindow.show() }

    func menuNeedsUpdate(_ menu: NSMenu) {
        guard menu === recent else { return }
        menu.removeAllItems()
        for u in NSDocumentController.shared.recentDocumentURLs {
            let i = NSMenuItem(title: u.deletingLastPathComponent().lastPathComponent + " — " + u.lastPathComponent, action: #selector(openRecent(_:)), keyEquivalent: "")
            i.target = self; i.representedObject = u
            i.image = NSWorkspace.shared.icon(forFile: u.path); i.image?.size = NSSize(width: 16, height: 16)
            menu.addItem(i)
        }
        if menu.items.isEmpty { menu.addItem(NSMenuItem(title: "No Recent Documents", action: nil, keyEquivalent: "")) }
        menu.addItem(.separator())
        let clear = NSMenuItem(title: "Clear Menu", action: #selector(clearRecent(_:)), keyEquivalent: "")
        clear.target = self
        menu.addItem(clear)
    }

    // MARK: Menus

    private func makeMenu() -> NSMenu {
        let main = NSMenu()
        func menu(_ title: String, _ items: [NSMenuItem]) {
            let m = NSMenu(title: title)
            items.forEach(m.addItem)
            let top = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            top.submenu = m
            main.addItem(top)
        }
        func item(_ title: String, _ sel: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: sel, keyEquivalent: key)
            i.keyEquivalentModifierMask = mods
            return i
        }
        recent.delegate = self
        let recentItem = NSMenuItem(title: "Open Recent", action: nil, keyEquivalent: "")
        recentItem.submenu = recent
        menu("Docnimble", [
            item("About Docnimble", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
            item("Check for Updates…", #selector(checkForUpdates(_:))),
            .separator(),
            item("Settings…", #selector(showSettings(_:)), ","),
            .separator(),
            item("Hide Docnimble", #selector(NSApplication.hide(_:)), "h"),
            item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item("Show All", #selector(NSApplication.unhideAllApplications(_:))),
            .separator(),
            item("Quit Docnimble", #selector(NSApplication.terminate(_:)), "q"),
        ])
        menu("File", [
            item("New Document…", #selector(newDocument(_:)), "n"),
            item("Open…", #selector(openDocument(_:)), "o"),
            recentItem,
            .separator(),
            item("Save", #selector(DocumentController.save(_:)), "s"),
            item("Revert to Saved", #selector(DocumentController.revert(_:))),
            .separator(),
            item("Name Current Version…", #selector(DocumentController.nameVersion(_:)), "s", [.command, .option]),
            item("Version History…", #selector(DocumentController.showVersionHistory(_:)), "h", [.command, .option, .shift]),
            .separator(),
            item("Export as PDF…", #selector(DocumentController.exportPDF(_:)), "p", [.command, .shift]),
            item("Export as Word Document…", #selector(DocumentController.exportWord(_:))),
            item("Import Word Edits…", #selector(DocumentController.importWord(_:))),
            item("Export for arXiv…", #selector(DocumentController.exportArxiv(_:))),
            item("Switch to a Journal Template…", #selector(DocumentController.switchTemplate(_:))),
            .separator(),
            item("Show in Finder", #selector(DocumentController.showInFinder(_:)), "r", [.command, .shift]),
            .separator(),
            item("Close", #selector(NSWindow.performClose(_:)), "w"),
        ])
        menu("Edit", [
            // the page keeps its own undo history; DocumentController sends these to the pane in front
            item("Undo", #selector(DocumentController.undoEdit(_:)), "z"),
            item("Redo", #selector(DocumentController.redoEdit(_:)), "z", [.command, .shift]),
            .separator(),
            item("Cut", #selector(NSText.cut(_:)), "x"),
            item("Copy", #selector(NSText.copy(_:)), "c"),
            item("Paste", #selector(NSText.paste(_:)), "v"),
            item("Paste and Match Style", #selector(NSTextView.pasteAsPlainText(_:)), "v", [.command, .option, .shift]),
            item("Select All", #selector(NSText.selectAll(_:)), "a"),
            .separator(),
            item("Find…", #selector(NSTextView.performFindPanelAction(_:)), "f").tagged(Int(NSTextFinder.Action.showFindInterface.rawValue)),
            .separator(),
            item("Suggesting (Track Changes)", #selector(DocumentController.toggleSuggesting(_:)), "e", [.command, .shift]),
            item("Ask the Agent About the Selection…", #selector(DocumentController.askAgent(_:)), "a", [.command, .shift]),
            .separator(),
            item("Spelling and Grammar", #selector(NSText.showGuessPanel(_:)), ":"),
            item("Check Document Now", #selector(NSText.checkSpelling(_:)), ";"),
        ])
        func insert(_ title: String, _ kind: String, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let i = item(title, #selector(DocumentController.insert(_:)), key, mods)
            i.representedObject = kind
            return i
        }
        func format(_ title: String, _ cmd: String, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let i = item(title, #selector(DocumentController.format(_:)), key, mods)
            i.representedObject = cmd
            return i
        }
        // the selection on the page, or as LaTeX in the source (⌘B: \textbf{…}, and again to take it off)
        menu("Format", [
            format("Bold", "bold", "b"),
            format("Italic", "italic", "i"),
            format("Underline", "underline", "u"),
            format("Strikethrough", "strikeThrough", "x", [.command, .shift]),
            format("Superscript", "superscript", "."),
            format("Subscript (⌘,)", "subscript"),      // ⌘, is Settings in the menus; the panes take it first
            format("Monospace", "mono"),
            .separator(),
            format("Bulleted List", "insertUnorderedList", "8", [.command, .shift]),
            format("Numbered List", "insertOrderedList", "7", [.command, .shift]),
            .separator(),
            format("Clear Formatting", "removeFormat"),
        ])
        // as in Google Docs: what can go in the document, at the caret on the page
        menu("Insert", [
            insert("Picture (Figure)…", "figure"),
            insert("Table…", "table"),
            insert("Equation", "equation", "m", [.command, .shift]),
            insert("Inline Maths", "math", "m"),
            .separator(),
            insert("Footnote", "footnote", "f", [.command, .option]),
            insert("Citation…", "cite"),
            insert("Cross-Reference…", "ref"),
            insert("Link…", "link", "k"),
            insert("Comment", "comment", "m", [.command, .option]),
            .separator(),
            insert("Quotation", "quote"),
            insert("Code Block", "code"),
            insert("Theorem", "theorem"),
            insert("Lemma", "lemma"),
            insert("Definition", "definition"),
            insert("Proof", "proof"),
            .separator(),
            insert("Special Characters…", "chars"),
            insert("Today's Date", "date"),
            insert("Horizontal Line", "hrule"),
            insert("Page Break", "pagebreak"),
            insert("Table of Contents", "toc"),
        ])
        menu("View", [
            item("Show Typeset PDF", #selector(DocumentController.typeset(_:)), "t"),   // ⌘B is bold on the page
            item("Show Page", #selector(DocumentController.showPageView(_:)), "1"),
            .separator(),
            item("Show Source Location on the Page", #selector(DocumentController.revealInPage(_:)), "j"),
            item("Show Source Location in the PDF", #selector(DocumentController.revealInPDF(_:)), "j", [.command, .option]),
            .separator(),
            item("Zoom In", #selector(DocumentController.zoomIn(_:)), "="),
            item("Zoom Out", #selector(DocumentController.zoomOut(_:)), "-"),
            item("Actual Size", #selector(DocumentController.actualSize(_:)), "0"),
            .separator(),
            item("Hide Source", #selector(DocumentController.toggleSourcePane(_:)), "1", [.command, .control]),
            item("Hide Page Pane", #selector(DocumentController.togglePagePane(_:)), "2", [.command, .control]),
            item("Toggle Sidebar", #selector(DocumentController.toggleSidebar(_:)), "s", [.command, .control]),
            item("Toggle Terminal", #selector(DocumentController.toggleTerminal(_:)), "`", [.control]),
            item("Show Messages", #selector(DocumentController.showMessages(_:)), "m", [.command, .control]),
            .separator(),
            item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
        ])
        menu("Window", [
            item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m", [.command, .control]),
            item("Zoom", #selector(NSWindow.performZoom(_:))),
            .separator(),
            item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:))),
        ])
        NSApp.windowsMenu = main.items.last?.submenu
        return main
    }
}

private extension NSMenuItem {
    func tagged(_ t: Int) -> NSMenuItem { tag = t; return self }
}
