import AppKit
import UniformTypeIdentifiers
import WebKit

/// A document's window: the sidebar (outline, files), the LaTeX source, the page (or the PDF), and under them the
/// terminal and the problems of the last typesetting run.
///
/// The .tex files are the document. The two panes stay in step as you type: an edit in the source draws the page
/// again a moment later; an edit on the page goes back into the source as LaTeX (latex.js rewrites only the
/// paragraphs edited there). ⌘S writes the edited files. A change on disk (an agent in the terminal) shows in both.
final class DocumentController: NSObject, NSWindowDelegate, NSMenuItemValidation {
    private(set) var window: NSWindow!
    private let sidebar = Sidebar()
    private let source = SourceEditor()
    private let page = PageView()
    private let pdf = PDFPane()
    private let bottom = BottomPanel()
    private var terminal: TerminalPanel { bottom.terminal }
    private let sourceHeader = PaneHeader("Source")
    private let pageHeader = PaneHeader("Page")
    private let status = NSTextField(labelWithString: "")
    private let words = NSTextField(labelWithString: "")
    private let spinner = NSProgressIndicator()
    private let view = NSSegmentedControl(labels: ["Page", "PDF"], trackingMode: .selectOne, target: nil, action: nil)
    private let outer = NSSplitView()
    private let panes = NSSplitView()
    private let typesetter = Typesetter()

    private(set) var project: Project?
    /// The file the source pane shows (a project path).
    private var current = ""
    private var problems: [Problem] = []
    private var watch: Timer?
    private var scanTick = 0
    private var askingAboutDisk = false
    private var renderWork: DispatchWorkItem?
    private var agentFiles: [String] = []
    private var closing = false
    private var history: VersionHistory?
    /// Outside edits being turned into suggestions now.
    private var suggesting = false
    /// In a test run: what would be asked of the agent.
    private var testAsked: ((String) -> Void)?
    private var testAskedMessage: String?
    /// Edits to the files from outside (the agent in the terminal, a sync) show as suggestions to accept or reject.
    static var suggestsOutsideEdits: Bool {
        get { UserDefaults.standard.object(forKey: "suggestOutsideEdits") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "suggestOutsideEdits") }
    }
    var onClose: ((DocumentController) -> Void)?

    override init() {
        super.init()
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1500, height: 940),
                         styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
        w.title = "Docnimble"
        w.minSize = NSSize(width: 900, height: 540)
        w.delegate = self
        w.isReleasedWhenClosed = false
        w.tabbingMode = .preferred
        window = w

        source.onEdit = { [weak self] in self?.sourceEdited() }
        source.onCaret = { [weak self] at in guard let self else { return }; self.page.reveal(at, file: self.current) }
        page.onEdited = { [weak self] files in self?.pageEdited(files) }
        page.onReveal = { [weak self] file, from, to in
            guard let self else { return }
            self.showSource(file.isEmpty ? (self.project?.main ?? "") : file, range: NSRange(location: from, length: max(0, to - from)))
        }
        page.onOutline = { [weak self] items, n in
            self?.sidebar.setOutline(items)
            self?.words.stringValue = n == 1 ? "1 word" : "\(n.formatted()) words"
        }
        page.onImage = { [weak self] name, data in self?.addPicture(name: name, data: data) }
        page.onChooseFigure = { [weak self] in self?.chooseFigure() }
        page.onAsk = { [weak self] prompt, noEdit, text, file, from, to in self?.ask(prompt, noEdit: noEdit, text: text, file: file, from: from, to: to) }
        bottom.git.beforeAction = { [weak self] done in guard let self else { return }; self.save(then: done) }
        bottom.git.afterPull = { [weak self] in self?.checkDisk(); self?.history?.reload() }
        bottom.git.afterCommit = { [weak self] in self?.history?.reload() }
        sidebar.onHeading = { [weak self] i in self?.showPage(); self?.page.call("DN.scrollToOutline(\(i))") }
        sidebar.onFile = { [weak self] path in self?.openInProject(path) }
        pdf.onSource = { [weak self] file, line in self?.showSourceLine(file, line) }
        bottom.problems.onSelect = { [weak self] p in
            guard let self, let f = p.file, let line = p.line, let proj = self.project else { return }
            self.showSourceLine(proj.url(f), line)
        }

        let save = NSButton(title: "Save", target: self, action: #selector(save(_:)))
        let typeset = NSButton(title: "Typeset PDF", target: self, action: #selector(typeset(_:)))
        for b in [save, typeset] { b.bezelStyle = .inline; b.controlSize = .small; b.font = Theme.font(11, .medium) }
        typeset.contentTintColor = Theme.accent
        typeset.toolTip = "Typeset with latexmk and show the PDF (⌘T)"
        save.toolTip = "Write the edits to the .tex files (⌘S)"
        view.target = self; view.action = #selector(switchView)
        view.selectedSegment = 0; view.controlSize = .small; view.font = Theme.font(11)
        for l in [status, words] { l.font = Theme.font(11); l.textColor = .secondaryLabelColor }
        spinner.style = .spinning; spinner.controlSize = .small; spinner.isDisplayedWhenStopped = false
        let versions = barButton("clock.arrow.circlepath", "Version history: named versions, and what changed between them (⌥⇧⌘H)", self, #selector(showVersionHistory(_:)))
        for v in [words, status, spinner, versions, save, typeset] { pageHeader.items.addArrangedSubview(v) }
        pageHeader.title.isHidden = true
        pageHeader.addSubview(view)
        view.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([view.leadingAnchor.constraint(equalTo: pageHeader.leadingAnchor, constant: 8),
                                     view.centerYAnchor.constraint(equalTo: pageHeader.centerYAnchor)])
        sourceHeader.items.addArrangedSubview(barButton("arrow.right.circle", "Show this place on the page (⌘J)", self, #selector(revealInPage(_:))))
        sourceHeader.items.addArrangedSubview(barButton("doc.viewfinder", "Show this place in the PDF (⌥⌘J)", self, #selector(revealInPDF(_:))))

        let side = column(PaneHeader("Document"), sidebar)
        let left = column(sourceHeader, source)
        let pageBox = NSView()
        for v in [page, pdf] {
            v.translatesAutoresizingMaskIntoConstraints = false
            pageBox.addSubview(v)
            NSLayoutConstraint.activate([v.leadingAnchor.constraint(equalTo: pageBox.leadingAnchor), v.trailingAnchor.constraint(equalTo: pageBox.trailingAnchor),
                                         v.topAnchor.constraint(equalTo: pageBox.topAnchor), v.bottomAnchor.constraint(equalTo: pageBox.bottomAnchor)])
        }
        pdf.isHidden = true
        let right = column(pageHeader, pageBox)
        panes.isVertical = true
        panes.dividerStyle = .thin
        for v in [side, left, right] { panes.addArrangedSubview(v) }
        panes.autosaveName = "DocnimblePanes3"
        panes.setHoldingPriority(.defaultLow + 2, forSubviewAt: 0)
        outer.isVertical = false
        outer.dividerStyle = .thin
        outer.addArrangedSubview(panes); outer.addArrangedSubview(bottom)
        outer.autosaveName = "DocnimbleTerminal"
        outer.setHoldingPriority(.defaultLow - 1, forSubviewAt: 0)
        outer.setHoldingPriority(.defaultLow + 1, forSubviewAt: 1)
        bottom.heightAnchor.constraint(greaterThanOrEqualToConstant: 28).isActive = true
        left.widthAnchor.constraint(greaterThanOrEqualToConstant: 260).isActive = true
        right.widthAnchor.constraint(greaterThanOrEqualToConstant: 380).isActive = true
        w.contentView = outer
        w.setFrameAutosaveName("DocnimbleWindow")
        if !w.setFrameUsingName("DocnimbleWindow") { w.center() }
        DispatchQueue.main.async { [self] in
            // first run: a narrow sidebar, the panes side by side, the terminal a quarter of the height
            if UserDefaults.standard.object(forKey: "NSSplitView Subview Frames DocnimblePanes3") == nil {
                panes.setPosition(190, ofDividerAt: 0)
                panes.setPosition(190 + (panes.bounds.width - 190) * 0.42, ofDividerAt: 1)
            }
            if UserDefaults.standard.object(forKey: "NSSplitView Subview Frames DocnimbleTerminal") == nil {
                outer.setPosition(outer.bounds.height * 0.74, ofDividerAt: 0)
            }
        }
        updateEdited()
    }

    private func column(_ header: NSView, _ body: NSView) -> NSView {
        let v = NSView()
        for s in [header, body] { s.translatesAutoresizingMaskIntoConstraints = false; v.addSubview(s) }
        NSLayoutConstraint.activate([
            header.leadingAnchor.constraint(equalTo: v.leadingAnchor), header.trailingAnchor.constraint(equalTo: v.trailingAnchor),
            header.topAnchor.constraint(equalTo: v.topAnchor),
            body.leadingAnchor.constraint(equalTo: v.leadingAnchor), body.trailingAnchor.constraint(equalTo: v.trailingAnchor),
            body.topAnchor.constraint(equalTo: header.bottomAnchor), body.bottomAnchor.constraint(equalTo: v.bottomAnchor),
        ])
        return v
    }

    func showWindow() { window.makeKeyAndOrderFront(nil) }

    /// Who the user is in tracked changes and comments: an id (their initials), name and colour.
    static var me: [String: String] {
        let d = UserDefaults.standard
        let name = d.string(forKey: "authorName") ?? (NSFullUserName().isEmpty ? NSUserName() : NSFullUserName())
        let initials = name.split(separator: " ").compactMap { $0.first.map(String.init) }.joined().uppercased()
        return ["id": d.string(forKey: "authorId") ?? (initials.isEmpty ? "ME" : initials), "name": name,
                "color": d.string(forKey: "authorColor") ?? "blue"]
    }

    // MARK: Opening

    func open(_ url: URL) {
        var isDir: ObjCBool = false
        var target = url
        if FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir), isDir.boolValue {
            // a folder: its main .tex
            let texs = ((try? FileManager.default.contentsOfDirectory(atPath: url.path)) ?? []).filter { $0.hasSuffix(".tex") }.sorted()
            guard let main = texs.first(where: { $0 == "main.tex" })
                    ?? texs.first(where: { Project.read(url.appendingPathComponent($0))?.contains("\\begin{document}") == true }) ?? texs.first else {
                alert("No .tex file in \(url.lastPathComponent)", "Choose a folder with a LaTeX document, or a .tex file.")
                return
            }
            target = url.appendingPathComponent(main)
        }
        guard Project.read(target) != nil else {
            alert("Couldn't open \(target.lastPathComponent)", "It isn't a text file Docnimble can read.")
            return
        }
        let (root, main, cur) = Project.containing(target)
        let proj = Project(root: root, main: main)
        if let old = project { AgentInstructions.remove(agentFiles, in: old.root) }
        project = proj
        current = proj.buffer(cur) != nil ? cur : main
        source.show(current, text: proj.buffers[current]?.text ?? "")
        renderPage(keep: false)
        window.title = (main as NSString).lastPathComponent
        window.representedURL = proj.mainURL
        window.subtitle = root.lastPathComponent
        updateSourceHeader()
        agentFiles = AgentInstructions.write(in: root)
        terminal.start(in: root.path, file: proj.url(current).path)
        bottom.git.set(folder: root)
        UserDefaults.standard.set(proj.mainURL.path, forKey: "lastFile")
        NSDocumentController.shared.noteNewRecentDocumentURL(proj.mainURL)
        let pdfURL = proj.mainURL.deletingPathExtension().appendingPathExtension("pdf")
        if FileManager.default.fileExists(atPath: pdfURL.path) { pdf.show(pdfURL) }
        startWatching()
        updateEdited()
        source.focus()
        runTestIfAsked()
    }

    private func updateSourceHeader() {
        guard let proj = project else { return }
        sourceHeader.title.stringValue = current + (current == proj.main ? "" : "  ·  in " + proj.main)
        sourceHeader.title.toolTip = proj.url(current).path
        sidebar.setFiles(proj.files, main: proj.main, current: current, dirty: proj.dirty)
        source.marks = marks(for: current)
    }

    /// A project file chosen in the sidebar: a text file in the source pane, anything else in its own app.
    private func openInProject(_ path: String) {
        guard let proj = project else { return }
        if proj.buffer(path) != nil { showSource(path, range: nil) } else { NSWorkspace.shared.open(proj.url(path)) }
    }

    /// Show a file in the source pane, and a stretch of it.
    private func showSource(_ path: String, range: NSRange?) {
        guard let proj = project, let b = proj.buffer(path) else { return }
        if path != current {
            current = path
            source.show(path, text: b.text)
            updateSourceHeader()
        }
        if let r = range { source.reveal(r) }
    }

    private func showSourceLine(_ file: URL, _ line: Int) {
        guard let proj = project else { return }
        let path = Project.relative(file, to: proj.root)
        guard proj.buffer(path) != nil else { return }
        showSource(path, range: nil)
        source.reveal(line: line)
        page.reveal(source.offset(ofLine: line), file: path)
        source.focus()
    }

    func showWelcome() {
        let a = NSAlert()
        a.messageText = "Open a LaTeX document"
        a.informativeText = "Docnimble edits LaTeX: as source on the left, and as a page you can edit like a word processor on the right."
        a.addButton(withTitle: "Open…"); a.addButton(withTitle: "New Document…"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window) { [self] r in
            if r == .alertFirstButtonReturn { openDocument(nil) } else if r == .alertSecondButtonReturn { newDocument(nil) }
        }
    }

    @objc func openDocument(_ sender: Any?) {
        let p = NSOpenPanel()
        p.allowedContentTypes = [UTType(filenameExtension: "tex") ?? .plainText, .folder]
        p.canChooseDirectories = true
        p.message = "Choose a .tex file (or a folder with one)."
        p.beginSheetModal(for: window) { r in
            guard r == .OK, let u = p.url else { return }
            DispatchQueue.main.async { (NSApp.delegate as? AppDelegate)?.open(u, from: self) }
        }
    }

    @objc func newDocument(_ sender: Any?) {
        // the kind of document, then where its folder goes
        let a = NSAlert()
        a.messageText = "New document"
        a.informativeText = "Docnimble makes a folder for it: LaTeX writes its files next to the document."
        let pick = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 320, height: 26))
        for t in Template.all { pick.addItem(withTitle: t.name); pick.lastItem?.toolTip = t.summary }
        a.accessoryView = pick
        a.addButton(withTitle: "Choose Where…"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window) { [self] r in
            guard r == .alertFirstButtonReturn else { return }
            let t = Template.all[max(0, pick.indexOfSelectedItem)]
            DispatchQueue.main.async {
                let p = NSSavePanel()
                p.nameFieldLabel = "Folder name:"
                p.nameFieldStringValue = "Untitled"
                p.message = "A folder for the new document (\(t.name.lowercased()))."
                p.beginSheetModal(for: self.window) { r in
                    guard r == .OK, let u = p.url else { return }
                    do {
                        let main = try t.create(in: u)
                        DispatchQueue.main.async { (NSApp.delegate as? AppDelegate)?.open(main, from: self) }
                    } catch { self.alert("Couldn't create the document", error.localizedDescription) }
                }
            }
        }
    }

    // MARK: Keeping the panes in step

    private func sourceEdited() {
        guard let proj = project, let b = proj.buffer(current) else { return }
        b.text = source.string
        updateEdited()
        // the page a moment after typing stops
        renderWork?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.renderPage(keep: true) }
        renderWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: w)
    }

    private func renderPage(keep: Bool) {
        guard let proj = project else { return }
        page.load(proj, me: Self.me, keep: keep)
    }

    /// The page's edits as LaTeX: into the files' buffers, and the source pane when it shows one of them.
    private func pageEdited(_ files: [String: String]) {
        guard let proj = project else { return }
        for (path, text) in files {
            guard let b = proj.buffers[path], b.text != text else { continue }
            b.text = text
            if path == current { source.setText(text) }
        }
        updateEdited()
    }

    private func updateEdited() {
        let dirty = project?.isDirty ?? false
        window.isDocumentEdited = dirty
        if !typesetter.isRunning { status.stringValue = project == nil ? "" : dirty ? "Edited" : "Saved" }
        if let proj = project { sidebar.setFiles(proj.files, main: proj.main, current: current, dirty: proj.dirty) }
    }

    // MARK: Saving

    @objc func save(_ sender: Any?) { save(then: nil) }

    /// Write the edited files (with the page's last edits); `then` runs once they are written (false: they weren't).
    func save(then: ((Bool) -> Void)?) {
        guard let proj = project else { then?(false); return }
        page.flush { [self] files in
            if let files { pageEdited(files) }
            let failed = proj.save()
            if !failed.isEmpty {
                alert("Couldn't save " + failed.map(\.0).joined(separator: ", "), failed.map(\.1).joined(separator: "\n"))
                then?(false)
                return
            }
            updateEdited()
            // drawn again from the saved files, so the page and the source agree to the byte
            renderPage(keep: true)
            if !pdf.isHidden && UserDefaults.standard.object(forKey: "typesetOnSave") as? Bool ?? true { runTypeset() }
            then?(true)
        }
    }

    @objc func revert(_ sender: Any?) {
        guard let proj = project else { return }
        proj.revert()
        source.setText(proj.buffers[current]?.text ?? "")
        renderPage(keep: true)
        updateEdited()
    }

    /// Ask to save before the document closes; `done(true)` once it may close.
    @discardableResult func confirmClose(_ done: @escaping (Bool) -> Void) -> NSApplication.TerminateReply {
        guard let proj = project else { finishClose(); done(true); return .terminateNow }
        page.flush { [self] files in
            if let files { pageEdited(files) }
            guard proj.isDirty else { finishClose(); done(true); return }
            let a = NSAlert()
            a.messageText = "Save the changes to \(proj.dirty.joined(separator: ", "))?"
            a.informativeText = "Your edits are lost if you don't save them."
            a.addButton(withTitle: "Save"); a.addButton(withTitle: "Don't Save"); a.addButton(withTitle: "Cancel")
            a.beginSheetModal(for: window) { [self] r in
                if r == .alertFirstButtonReturn { save { ok in if ok { self.finishClose() }; done(ok) } }
                else if r == .alertSecondButtonReturn { proj.revert(); finishClose(); done(true) }
                else { done(false) }
            }
        }
        return .terminateLater
    }

    private func finishClose() {
        terminal.terminate()
        typesetter.stop()
        watch?.invalidate()
        history?.window.close()
        if let proj = project { AgentInstructions.remove(agentFiles, in: proj.root); agentFiles = [] }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if closing { return true }
        confirmClose { [weak self] ok in
            guard let self, ok else { return }
            self.closing = true
            self.window.close()
        }
        return false
    }

    func windowWillClose(_ n: Notification) {
        if !closing { finishClose() }
        onClose?(self)
    }

    // MARK: Changes on disk

    private func startWatching() {
        watch?.invalidate()
        watch = Timer.scheduledTimer(withTimeInterval: 0.8, repeats: true) { [weak self] _ in self?.checkDisk() }
    }

    private func checkDisk() {
        guard let proj = project, !askingAboutDisk else { return }
        scanTick += 1
        var redraw = false
        // new files (an agent made a chapter): listed, and drawn when the document brings them in
        if scanTick % 4 == 0 {
            let before = proj.files
            if !proj.rescan().isEmpty { redraw = true }
            if proj.files != before { updateSourceHeader() }
        }
        if suggesting { return }
        let changed = proj.changedOnDisk()
        // edits from outside, as suggestions (not while git pulls: those are the collaborators' commits, taken whole)
        if Self.suggestsOutsideEdits, !bottom.git.pulling, changed.keys.contains(where: { $0.hasSuffix(".tex") }) {
            suggestOutside(changed)
            return
        }
        for (path, text) in changed where proj.buffers[path]?.dirty == false {
            guard let b = proj.buffers[path] else { continue }
            b.text = text; b.disk = text
            if path == current { source.setText(text) }
            redraw = true
        }
        let clashing = changed.filter { proj.buffers[$0.key]?.dirty == true && proj.buffers[$0.key]?.text != $0.value }
        if redraw { renderPage(keep: true); updateEdited() }
        guard !clashing.isEmpty else { return }
        askingAboutDisk = true
        let a = NSAlert()
        a.messageText = clashing.keys.sorted().joined(separator: ", ") + " changed on disk"
        a.informativeText = "Something else (an agent in the terminal?) changed the file while you had edits here."
        a.addButton(withTitle: "Load the File (Discard My Edits)"); a.addButton(withTitle: "Keep My Edits")
        a.beginSheetModal(for: window) { [self] r in
            askingAboutDisk = false
            for (path, text) in clashing {
                guard let b = proj.buffers[path] else { continue }
                b.disk = text
                if r == .alertFirstButtonReturn { b.text = text; if path == current { source.setText(text) } }
            }
            renderPage(keep: true)
            updateEdited()
        }
    }

    // MARK: Versions

    /// The document's files as they are here now (with edits not saved yet).
    private func snapshot(_ proj: Project) -> [String: String] { proj.buffers.mapValues(\.text) }

    @objc func nameVersion(_ sender: Any?) {
        guard let proj = project else { return }
        page.flush { [self] files in
            if let files { pageEdited(files) }
            let a = NSAlert()
            a.messageText = "Name the current version"
            a.informativeText = "A copy of the document as it is now, to go back to or compare with later. It is kept in the document's folder, in .docnimble/versions."
            let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 22))
            field.placeholderString = VersionHistory.when(Date())
            a.accessoryView = field
            a.addButton(withTitle: "Name Version"); a.addButton(withTitle: "Cancel")
            a.window.initialFirstResponder = field
            let host = history?.window.isKeyWindow == true ? history!.window : window!
            a.beginSheetModal(for: host) { [self] r in
                guard r == .alertFirstButtonReturn else { return }
                let name = field.stringValue.trimmingCharacters(in: .whitespaces)
                do {
                    let v = try VersionStore(root: proj.root).create(name: name.isEmpty ? field.placeholderString ?? "Version" : name,
                                                                    author: Self.me["name"] ?? "", main: proj.main, files: snapshot(proj))
                    status.stringValue = "Named “\(v.name)”"
                    history?.reload()
                } catch { alert("Couldn't name the version", error.localizedDescription) }
            }
        }
    }

    @objc func showVersionHistory(_ sender: Any?) {
        guard let proj = project else { return }
        page.flush { [self] files in
            if let files { pageEdited(files) }
            if history == nil {
                let h = VersionHistory(store: VersionStore(root: proj.root), root: proj.root, title: proj.main)
                h.current = { [weak self] in
                    guard let self, let p = self.project else { return ("main.tex", [:], false) }
                    return (p.main, self.snapshot(p), p.isDirty)
                }
                h.onRestore = { [weak self] v in self?.restore(v, confirm: true) }
                h.onNameVersion = { [weak self] in self?.nameVersion(nil) }
                h.onClose = { [weak self] in self?.history = nil }
                if let f = window.screen?.visibleFrame { h.window.setFrameTopLeftPoint(NSPoint(x: window.frame.minX + 40, y: min(window.frame.maxY - 30, f.maxY))) }
                history = h
            }
            history?.reload()
            history?.show()
        }
    }

    /// Go back to a version: the document as it is now is named first ("Before restoring …"), then the version's files
    /// are put back and saved.
    func restore(_ v: Version, confirm: Bool) {
        guard let proj = project else { return }
        let go = { [self] in
            page.flush { [self] files in
                if let files { pageEdited(files) }
                let store = VersionStore(root: proj.root)
                do { try store.create(name: "Before restoring “\(v.name)”", author: Self.me["name"] ?? "", main: proj.main, files: snapshot(proj)) }
                catch { alert("Couldn't keep the current version", error.localizedDescription); return }
                for (p, t) in store.files(v) { proj.set(p, text: t) }
                let failed = proj.save()
                if !failed.isEmpty { alert("Couldn't save " + failed.map(\.0).joined(separator: ", "), failed.map(\.1).joined(separator: "\n")) }
                proj.rescan()
                source.setText(proj.buffers[current]?.text ?? "")
                renderPage(keep: false)
                updateEdited()
                status.stringValue = "Restored “\(v.name)”"
                history?.reload(select: [""])
            }
        }
        guard confirm else { go(); return }
        let a = NSAlert()
        a.messageText = "Restore “\(v.name)”?"
        a.informativeText = "The document goes back to this version and is saved. The text as it is now is kept as a version first, so you can come back to it."
        a.addButton(withTitle: "Restore"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: history?.window ?? window) { r in if r == .alertFirstButtonReturn { go() } }
    }

    // MARK: The agent

    /// The page's ✦ Ask: the request and the passage, to the agent in the terminal. The document is saved first, so
    /// the agent reads what is on the screen; its edits come back as suggestions (`suggestOutside`).
    private func ask(_ prompt: String, noEdit: Bool, text: String, file: String, from: Int, to: Int) {
        guard let proj = project else { return }
        save { [self] ok in
            guard ok else { return }
            let path = file.isEmpty ? proj.main : file
            let src = proj.buffers[path]?.text ?? ""
            let (a, b) = Self.lines(of: text, in: src, near: from, to)
            let quote = text.count > 260 ? String(text.prefix(130)) + " … " + String(text.suffix(110)) : text
            var msg = "In \(path)" + (a > 0 ? (a == b ? ", line \(a)" : ", lines \(a)–\(b)") : "") + (quote.isEmpty ? "" : " (the passage “\(quote)”)") + ": " + prompt
            if !noEdit { msg += " Edit \(path) in place, changing only that passage; I review your edits as suggestions in Docnimble." }
            if let t = testAsked { t(msg); return }
            bottom.show(tab: 0)
            terminal.ask(msg)
            status.stringValue = "Asked \(terminal.agentName)"
        }
    }

    /// The lines (1-based) of a file a passage of the page is on: its first and last words, looked for near where the
    /// page says it is. (0, 0) when they aren't found.
    static func lines(of text: String, in src: String, near from: Int, _ to: Int) -> (Int, Int) {
        let ns = src as NSString
        let words = text.components(separatedBy: CharacterSet.letters.inverted).filter { $0.count >= 3 }
        func find(_ w: String?, near at: Int) -> Int? {
            guard let w else { return nil }
            var best: Int?, r = NSRange(location: 0, length: ns.length)
            while true {
                let f = ns.range(of: w, options: [], range: r)
                if f.location == NSNotFound { break }
                if best == nil || abs(f.location - at) < abs(best! - at) { best = f.location }
                r = NSRange(location: f.location + f.length, length: ns.length - f.location - f.length)
            }
            return best
        }
        let line = { (o: Int) in ns.substring(to: min(o, ns.length)).filter { $0 == "\n" }.count + 1 }
        let start = find(words.first, near: max(0, from)) ?? (from >= 0 ? from : nil)
        let end = find(words.last, near: max(0, to)) ?? (to >= 0 ? to : nil)
        guard let start else { return (0, 0) }
        return (line(start), line(max(start, end ?? start)))
    }

    /// Their edits of the files (an agent's, or anyone's outside Docnimble) as suggestions on the page, against the
    /// files as they were. Files the page doesn't show (a .bib) are taken as they are.
    private func suggestOutside(_ changed: [String: String]) {
        guard let proj = project else { return }
        suggesting = true
        let before = Dictionary(uniqueKeysWithValues: changed.keys.compactMap { p in proj.buffers[p].map { (p, $0.text) } })
        var base: [String: String] = [:], theirs: [String: String] = [:]
        for (p, b) in proj.buffers { base[p] = b.disk; theirs[p] = changed[p] ?? b.disk }
        // a file they made (a new chapter)
        for p in proj.rescan() where changed[p] == nil { theirs[p] = proj.buffers[p]?.text }
        func pack(_ f: [String: String]) -> [String: Any] {
            ["tex": f[proj.main] ?? "", "path": proj.main, "files": f.filter { $0.key.hasSuffix(".tex") && $0.key != proj.main },
             "bibs": f.filter { $0.key.hasSuffix(".bib") }]
        }
        let who = terminal.foregroundCommand != nil ? terminal.agentName : "Outside edit"
        let id = who.replacingOccurrences(of: #"[^A-Za-z0-9]"#, with: "", options: .regularExpression)
        page.suggest(base: pack(base), theirs: pack(theirs), author: ["id": id.isEmpty ? "AI" : id, "name": who, "color": "orange"]) { [self] r in
            suggesting = false
            for (p, t) in changed { proj.buffers[p]?.disk = t }
            guard let r else {
                // the page couldn't: take their files as they are
                for (p, t) in changed { proj.buffers[p]?.text = t }
                source.setText(proj.buffers[current]?.text ?? "")
                renderPage(keep: true); updateEdited()
                return
            }
            let files = r["files"] as? [String: String] ?? [:]
            let newIncludes = Set(r["newIncludes"] as? [String] ?? [])
            var redraw = !newIncludes.isEmpty
            for (p, t) in changed {
                guard let b = proj.buffers[p] else { continue }
                if let f = files[p], !newIncludes.contains(p) {
                    // nothing the page shows changed (a comment, a macro): theirs as it is
                    if f == before[p] { b.text = t; redraw = true } else { b.text = f }
                } else { b.text = t }
            }
            source.setText(proj.buffers[current]?.text ?? "")
            if redraw { renderPage(keep: true) }
            updateEdited()
            let n = (r["suggested"] as? NSNumber)?.intValue ?? 0, direct = r["direct"] as? [String] ?? []
            status.stringValue = n + direct.count == 0 ? "\(who) changed " + changed.keys.sorted().joined(separator: ", ")
                : "\(who)'s edits: \(n) suggestion\(n == 1 ? "" : "s")" + (direct.isEmpty ? "" : ", " + direct.joined(separator: "; "))
        }
    }

    @objc func toggleOutsideSuggestions(_ sender: Any?) { Self.suggestsOutsideEdits.toggle() }
    @objc func askAgent(_ sender: Any?) { page.call("DN.exec('ask')") }

    // MARK: Word

    @objc func exportWord(_ sender: Any?) {
        guard let proj = project else { return }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [UTType(filenameExtension: "docx") ?? .data]
        panel.nameFieldStringValue = ((proj.main as NSString).lastPathComponent as NSString).deletingPathExtension + ".docx"
        panel.directoryURL = proj.root
        panel.message = "A Word document for co-authors. When it comes back, File ▸ Import Word Edits shows their changes as suggestions."
        panel.beginSheetModal(for: window) { [self] r in
            guard r == .OK, let url = panel.url else { return }
            page.flush { [self] files in
                if let files { pageEdited(files) }
                let id = String(UUID().uuidString.prefix(8)).lowercased()
                let iso = ISO8601DateFormatter().string(from: Date())
                page.request("DN.exportWord(opts)", ["opts": ["id": id, "title": window.title, "author": Self.me["name"] ?? "", "date": iso]]) { [self] r, err in
                    guard let parts = r?["parts"] as? [String: String] else { alert("Couldn't make the Word document", err ?? ""); return }
                    let media = r?["media"] as? [[String: Any]] ?? []
                    spinner.startAnimation(nil)
                    DispatchQueue.global(qos: .userInitiated).async { [self] in
                        let result = Result { try WordFile.write(parts: parts, media: media, root: proj.root, to: url) }
                        DispatchQueue.main.async { [self] in
                            spinner.stopAnimation(nil)
                            if case .failure(let e) = result { alert("Couldn't write \(url.lastPathComponent)", e.localizedDescription); return }
                            // kept, to compare their copy with when it comes back
                            try? WordExports(root: proj.root).keep(url, id: id)
                            _ = try? VersionStore(root: proj.root).create(name: "Sent as Word: " + url.lastPathComponent, author: Self.me["name"] ?? "",
                                                                         main: proj.main, files: snapshot(proj))
                            history?.reload()
                            status.stringValue = "Exported " + url.lastPathComponent
                        }
                    }
                }
            }
        }
    }

    @objc func importWord(_ sender: Any?) {
        guard let proj = project else { return }
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [UTType(filenameExtension: "docx") ?? .data]
        panel.directoryURL = proj.root
        panel.message = "A co-author's copy of the Word document Docnimble made. Their changes become suggestions on the page."
        panel.beginSheetModal(for: window) { [self] r in
            guard r == .OK, let url = panel.url else { return }
            importWord(url, into: proj)
        }
    }

    func importWord(_ url: URL, into proj: Project) {
        let theirs: [String: String]
        do { theirs = try WordFile.parts(of: url) } catch { alert("Couldn't read \(url.lastPathComponent)", error.localizedDescription); return }
        let sentURL = WordExports(root: proj.root).sent(id: WordFile.exportID(theirs))
        let sent = sentURL.flatMap { try? WordFile.parts(of: $0) }
        page.flush { [self] files in
            if let files { pageEdited(files) }
            _ = try? VersionStore(root: proj.root).create(name: "Before importing " + url.lastPathComponent, author: Self.me["name"] ?? "",
                                                         main: proj.main, files: snapshot(proj))
            page.request("DN.importWord(theirs, sent)", ["theirs": theirs, "sent": sent as Any? ?? NSNull()]) { [self] r, err in
                guard let r else { alert("Couldn't read the edits in \(url.lastPathComponent)", err ?? ""); return }
                if let files = r["files"] as? [String: String] { pageEdited(files) }
                history?.reload()
                let n = (r["suggested"] as? NSNumber)?.intValue ?? 0
                let who = r["author"] as? String ?? "Word"
                let skipped = r["skipped"] as? [String] ?? []
                var text = n == 0 ? "Nothing in \(url.lastPathComponent) differs from the document."
                    : "\(who)'s changes are on the page as \(n) suggestion\(n == 1 ? "" : "s"), with their comments. Accept or reject them in the margin."
                if !skipped.isEmpty { text += "\n\nNot brought over (change these in the source): " + skipped.joined(separator: "; ") + "." }
                if sent == nil { text += "\n\nThis copy isn't one Docnimble sent out, so every difference from the document is marked." }
                text += "\n\nThe document as it was is kept as the version “Before importing \(url.lastPathComponent)”."
                alert("Imported \(url.lastPathComponent)", text)
            }
        }
    }

    /// A Word document opened (not one of ours to compare): a new LaTeX document beside it, made from it.
    func convertWord(_ url: URL) {
        let parts: [String: String]
        do { parts = try WordFile.parts(of: url) } catch { alert("Couldn't read \(url.lastPathComponent)", error.localizedDescription); return }
        page.request("DN.wordToLatex(parts)", ["parts": parts]) { [self] r, err in
            guard let body = r?["body"] as? String else { alert("Couldn't read \(url.lastPathComponent)", err ?? ""); return }
            let title = WordFile.title(parts) ?? url.deletingPathExtension().lastPathComponent
            let author = r?["author"] as? String ?? ""
            let esc = { (s: String) in s.replacingOccurrences(of: #"([&%$#_{}])"#, with: "\\$1", options: .regularExpression) }
            let tex = """
            \\documentclass[11pt]{article}
            \\usepackage{amsmath,amssymb}
            \\usepackage{graphicx}
            \\usepackage[normalem]{ulem}
            \\usepackage{hyperref}
            \\usepackage{changes}

            \\title{\(esc(title))}
            \\author{\(esc(author))}
            \\date{}

            \\begin{document}
            \\maketitle

            \(body)
            \\end{document}

            """
            var target = url.deletingPathExtension().appendingPathExtension("tex")
            var n = 2
            while FileManager.default.fileExists(atPath: target.path) {
                target = url.deletingLastPathComponent().appendingPathComponent(url.deletingPathExtension().lastPathComponent + "-\(n).tex"); n += 1
            }
            do { try tex.write(to: target, atomically: true, encoding: .utf8) } catch { alert("Couldn't write \(target.lastPathComponent)", error.localizedDescription); return }
            open(target)
            status.stringValue = "Made \(target.lastPathComponent) from \(url.lastPathComponent)"
        }
    }

    // MARK: Submitting

    @objc func exportArxiv(_ sender: Any?) {
        guard let proj = project else { return }
        save { [self] ok in
            guard ok else { return }
            spinner.startAnimation(nil)
            status.stringValue = "Making the arXiv upload…"
            // typeset first, so the .bbl is current
            typesetter.run(proj) { [self] _, found, _ in
                bottom.setProblems(found)
                DispatchQueue.global(qos: .userInitiated).async { [self] in
                    let rep = ArxivExport.make(proj)
                    DispatchQueue.main.async { [self] in
                        spinner.stopAnimation(nil)
                        status.stringValue = rep.zip == nil ? "No arXiv upload" : "Made " + (rep.zip?.lastPathComponent ?? "")
                        let a = NSAlert()
                        a.alertStyle = rep.errors.isEmpty ? .informational : .warning
                        a.messageText = rep.zip.map { (rep.errors.isEmpty ? "Ready for arXiv: " : "Made, with problems: ") + $0.lastPathComponent } ?? "Couldn't make the arXiv upload"
                        var lines: [String] = []
                        lines.append("\(rep.files.count) file\(rep.files.count == 1 ? "" : "s"), \(ByteCountFormatter.string(fromByteCount: Int64(rep.bytes), countStyle: .file)): " + rep.files.prefix(8).joined(separator: ", ") + (rep.files.count > 8 ? ", …" : ""))
                        lines.append(rep.builds ? "✓ It typesets on its own." : "✗ It doesn't typeset on its own yet.")
                        lines += rep.errors.map { "✗ " + $0 }
                        lines += rep.warnings.map { "• " + $0 }
                        a.informativeText = lines.joined(separator: "\n\n")
                        a.addButton(withTitle: "OK")
                        if rep.zip != nil { a.addButton(withTitle: "Show in Finder") }
                        a.beginSheetModal(for: window) { r in
                            if r == .alertSecondButtonReturn, let z = rep.zip { NSWorkspace.shared.activateFileViewerSelecting([z]) }
                        }
                    }
                }
            }
        }
    }

    @objc func switchTemplate(_ sender: Any?) {
        guard let proj = project else { return }
        let a = NSAlert()
        a.messageText = "Switch to a journal's template"
        a.informativeText = "Docnimble makes a new main file beside this one, with your title, authors, abstract, text, macros and bibliography in the template, and opens it. This document doesn't change."
        let pick = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 300, height: 26))
        for j in Journal.all { pick.addItem(withTitle: j.name); pick.lastItem?.toolTip = j.summary }
        a.accessoryView = pick
        a.addButton(withTitle: "Make It"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window) { [self] r in
            guard r == .alertFirstButtonReturn else { return }
            save { [self] ok in
                guard ok, let text = proj.buffers[proj.main]?.text else { return }
                let j = Journal.all[max(0, pick.indexOfSelectedItem)]
                let base = proj.mainURL.deletingPathExtension().lastPathComponent
                var target = proj.mainURL.deletingLastPathComponent().appendingPathComponent(base + "-" + j.slug + ".tex")
                var n = 2
                while FileManager.default.fileExists(atPath: target.path) {
                    target = proj.mainURL.deletingLastPathComponent().appendingPathComponent(base + "-" + j.slug + "-\(n).tex"); n += 1
                }
                do { try j.switched(from: text).write(to: target, atomically: true, encoding: .utf8) }
                catch { alert("Couldn't write \(target.lastPathComponent)", error.localizedDescription); return }
                (NSApp.delegate as? AppDelegate)?.open(target, from: nil)
            }
        }
    }

    // MARK: Pictures

    private func addPicture(name: String, data: Data) {
        guard let proj = project else { return }
        do {
            let path = try proj.add(data: data, name: name, in: "figures")
            page.call("DN.insertFigure(\(PageView.js(path)))")
            updateSourceHeader()
        } catch { alert("Couldn't add the picture", error.localizedDescription) }
    }

    private func chooseFigure() {
        guard let proj = project else { return }
        let p = NSOpenPanel()
        p.allowedContentTypes = [.png, .jpeg, .pdf, UTType(filenameExtension: "eps") ?? .image]
        p.message = "Choose a picture for the figure. Pictures from outside the project are copied into figures/."
        p.directoryURL = proj.root
        p.beginSheetModal(for: window) { [self] r in
            guard r == .OK, let u = p.url else { return }
            if u.standardizedFileURL.path.hasPrefix(proj.root.path + "/") {
                page.call("DN.insertFigure(\(PageView.js(Project.relative(u, to: proj.root))))")
            } else if let d = try? Data(contentsOf: u) { addPicture(name: u.lastPathComponent, data: d) }
        }
    }

    // MARK: Typesetting and the PDF

    @objc func typeset(_ sender: Any?) { save { [self] ok in if ok { runTypeset(show: true) } } }

    private func runTypeset(show: Bool = false) {
        guard let proj = project, !typesetter.isRunning else { return }
        spinner.startAnimation(nil)
        status.stringValue = "Typesetting…"
        typesetter.run(proj) { [self] pdfURL, found, failure in
            spinner.stopAnimation(nil)
            problems = found
            bottom.setProblems(found)
            source.marks = marks(for: current)
            updateEdited()
            if let u = pdfURL { pdf.show(u); if show { showPDF() } }
            let errors = found.filter { $0.level == .error }
            if !errors.isEmpty {
                status.stringValue = errors.count == 1 ? "1 error" : "\(errors.count) errors"
                bottom.show(problems: true)
                if outer.isSubviewCollapsed(bottom) || bottom.frame.height < 60 { outer.setPosition(outer.bounds.height * 0.74, ofDividerAt: 0) }
            } else if let failure { alert("LaTeX stopped", failure) }
        }
    }

    /// Lines of a file with problems: line -> whether one is an error.
    private func marks(for path: String) -> [Int: Bool] {
        var out: [Int: Bool] = [:]
        for p in problems where p.file == path && p.level != .badbox {
            if let l = p.line { out[l] = (out[l] ?? false) || p.level == .error }
        }
        return out
    }

    @objc private func switchView() { if view.selectedSegment == 1 { showPDF() } else { showPage() } }
    private func showPDF() { view.selectedSegment = 1; page.isHidden = true; pdf.isHidden = false }
    private func showPage() { view.selectedSegment = 0; pdf.isHidden = true; page.isHidden = false }

    @objc func revealInPage(_ sender: Any?) { showPage(); page.reveal(source.text.selectedRange().location, file: current) }

    @objc func revealInPDF(_ sender: Any?) {
        guard let proj = project else { return }
        showPDF()
        pdf.reveal(file: proj.url(current), line: source.line(at: source.text.selectedRange().location))
    }

    @objc func toggleTerminal(_ sender: Any?) {
        let collapsed = outer.isSubviewCollapsed(bottom) || bottom.frame.height < 30
        outer.setPosition(collapsed ? outer.bounds.height * 0.74 : outer.bounds.height, ofDividerAt: 0)
        if collapsed { terminal.focus() }
    }

    @objc func toggleSidebar(_ sender: Any?) {
        let side = panes.arrangedSubviews[0]
        panes.setPosition(side.frame.width < 20 ? 190 : 0, ofDividerAt: 0)
    }

    @objc func showInFinder(_ sender: Any?) { if let proj = project { NSWorkspace.shared.activateFileViewerSelecting([proj.url(current)]) } }

    // MARK: Edit menu: undo, find, suggesting

    private var pageHasFocus: Bool {
        guard let r = window.firstResponder as? NSView else { return false }
        return r === page.web || r.isDescendant(of: page.web)
    }

    @objc func undoEdit(_ sender: Any?) { if pageHasFocus { page.call("DN.undo()") } else { window.firstResponder?.undoManager?.undo() } }
    @objc func redoEdit(_ sender: Any?) { if pageHasFocus { page.call("DN.redo()") } else { window.firstResponder?.undoManager?.redo() } }

    /// Edit ▸ Find with the page in front: the page's own find bar (the source pane's text view handles its own).
    @objc func performFindPanelAction(_ sender: Any?) {
        if pdf.isHidden { page.call("DN.find()") }
    }

    @objc func toggleSuggesting(_ sender: Any?) {
        page.call("document.getElementById('mode').value") { [weak self] v in
            self?.page.call("DN.setMode('\((v as? String) == "suggest" ? "edit" : "suggest")')")
        }
    }

    @objc func setAuthor(_ sender: Any?) {
        let a = NSAlert()
        a.messageText = "Your name in comments and suggestions"
        a.informativeText = "Tracked changes and comments carry an author id (\\added[id=…]) and a name, which LaTeX shows."
        let name = NSTextField(frame: NSRect(x: 0, y: 30, width: 280, height: 22))
        let id = NSTextField(frame: NSRect(x: 0, y: 0, width: 100, height: 22))
        name.stringValue = Self.me["name"] ?? ""; id.stringValue = Self.me["id"] ?? ""
        name.placeholderString = "Name"; id.placeholderString = "Id (initials)"
        let box = NSView(frame: NSRect(x: 0, y: 0, width: 280, height: 52))
        box.addSubview(name); box.addSubview(id)
        a.accessoryView = box
        a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window) { [self] r in
            guard r == .alertFirstButtonReturn else { return }
            let n = name.stringValue.trimmingCharacters(in: .whitespaces)
            let i = id.stringValue.replacingOccurrences(of: #"[^A-Za-z0-9]"#, with: "", options: .regularExpression)
            if !n.isEmpty { UserDefaults.standard.set(n, forKey: "authorName") }
            if !i.isEmpty { UserDefaults.standard.set(i, forKey: "authorId") }
            renderPage(keep: true)
        }
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(save(_:)), #selector(typeset(_:)), #selector(revert(_:)), #selector(showInFinder(_:)),
             #selector(revealInPage(_:)), #selector(revealInPDF(_:)), #selector(toggleSuggesting(_:)),
             #selector(nameVersion(_:)), #selector(showVersionHistory(_:)), #selector(exportWord(_:)), #selector(importWord(_:)),
             #selector(exportArxiv(_:)), #selector(switchTemplate(_:)), #selector(askAgent(_:)):
            return project != nil
        case #selector(toggleOutsideSuggestions(_:)):
            item.state = Self.suggestsOutsideEdits ? .on : .off
            return true
        case #selector(undoEdit(_:)): return pageHasFocus || window.firstResponder?.undoManager?.canUndo == true
        case #selector(redoEdit(_:)): return pageHasFocus || window.firstResponder?.undoManager?.canRedo == true
        default: return true
        }
    }

    private func alert(_ title: String, _ text: String) {
        let a = NSAlert()
        a.messageText = title
        a.informativeText = text
        a.addButton(withTitle: "OK")
        if window.attachedSheet == nil { a.beginSheetModal(for: window) } else { a.runModal() }
    }

    // MARK: Tests (DOCNIMBLE_TEST)

    /// DOCNIMBLE_TEST=<results.json> DOCNIMBLE_TEST_SCRIPT=<script.js>: run the script in the page once the
    /// document is drawn (an async function body; it returns {save, ...}), save when it asks, write the results and
    /// the project's files, and quit.
    private func runTestIfAsked() {
        let env = ProcessInfo.processInfo.environment
        guard let out = env["DOCNIMBLE_TEST"], let scriptPath = env["DOCNIMBLE_TEST_SCRIPT"],
              let script = try? String(contentsOfFile: scriptPath, encoding: .utf8) else { return }
        // DOCNIMBLE_TEST_VERSIONS: name a version before the script and one after, compare them, restore the first
        let versions = env["DOCNIMBLE_TEST_VERSIONS"] != nil
        // DOCNIMBLE_TEST_TEMPLATES=<dir>: every template's files, and the project switched to each journal's, written out
        if let dir = env["DOCNIMBLE_TEST_TEMPLATES"], let proj = project {
            let out = URL(fileURLWithPath: dir)
            for (k, t) in Template.all.enumerated() {
                for (p, text) in t.files {
                    let u = out.appendingPathComponent("new-\(k)").appendingPathComponent(p)
                    try? FileManager.default.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try? text.write(to: u, atomically: true, encoding: .utf8)
                }
            }
            for j in Journal.all { try? j.switched(from: proj.buffers[proj.main]?.text ?? "").write(to: proj.root.appendingPathComponent("main-\(j.slug).tex"), atomically: true, encoding: .utf8) }
            _exit(0)
        }
        if env["DOCNIMBLE_TEST_ASK"] != nil {
            testAsked = { [weak self] msg in self?.testAskedMessage = msg }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [self] in
            if versions, let proj = project { _ = try? VersionStore(root: proj.root).create(name: "Before", author: "Test", main: proj.main, files: snapshot(proj)) }
            page.web.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { [self] result in
                var report: [String: Any] = [:]
                switch result {
                case .success(let v): report["script"] = v
                case .failure(let e): report["error"] = "\(e)"
                }
                var finish: () -> Void = {}
                finish = { [self] in
                    // DOCNIMBLE_TEST_TYPESET: typeset too, and report the PDF and the problems
                    if env["DOCNIMBLE_TEST_TYPESET"] != nil, report["problems"] == nil, let proj = project {
                        report["problems"] = []
                        typesetter.run(proj) { pdfURL, found, failure in
                            report["pdf"] = pdfURL?.path
                            report["failure"] = failure
                            report["problems"] = found.map { ["level": $0.level.rawValue, "file": $0.file ?? "", "line": $0.line ?? 0, "message": $0.message] }
                            finish()
                        }
                        return
                    }
                    // DOCNIMBLE_TEST_AGENT=<path>=<file>: an agent writes <file> over <path>; its edits become suggestions
                    if let spec = env["DOCNIMBLE_TEST_AGENT"], report["agent"] == nil, let proj = project, let eq = spec.firstIndex(of: "=") {
                        report["agent"] = [:]
                        let path = String(spec[..<eq]), file = String(spec[spec.index(after: eq)...])
                        try? (Project.read(URL(fileURLWithPath: file)) ?? "").write(to: proj.url(path), atomically: true, encoding: .utf8)
                        DispatchQueue.main.asyncAfter(deadline: .now() + 3.5) { [self] in
                            report["agent"] = ["status": status.stringValue, "buffer": proj.buffers[path]?.text ?? "", "dirty": proj.dirty]
                            save { _ in DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: finish) }
                        }
                        return
                    }
                    // DOCNIMBLE_TEST_WORD=<dir>: export a .docx to <dir>/sent.docx; a co-author's copy (DOCNIMBLE_TEST_WORD_EDIT=
                    // "old→new|old→new" in its XML) is imported back as suggestions and saved
                    if let dir = env["DOCNIMBLE_TEST_WORD"], report["word"] == nil, let proj = project {
                        report["word"] = [:]
                        let sentURL = URL(fileURLWithPath: dir).appendingPathComponent("sent.docx")
                        let id = "test1"
                        page.request("DN.exportWord(opts)", ["opts": ["id": id, "title": "Test", "author": "Tester"]]) { [self] r, err in
                            guard let parts = r?["parts"] as? [String: String] else { report["word"] = ["error": err ?? "no parts"]; finish(); return }
                            do {
                                try WordFile.write(parts: parts, media: r?["media"] as? [[String: Any]] ?? [], root: proj.root, to: sentURL)
                                try WordExports(root: proj.root).keep(sentURL, id: id)
                                var theirs = try WordFile.parts(of: sentURL)
                                for pair in (env["DOCNIMBLE_TEST_WORD_EDIT"] ?? "").components(separatedBy: "|") where pair.contains("→") {
                                    let x = pair.components(separatedBy: "→")
                                    theirs["word/document.xml"] = theirs["word/document.xml"]?.replacingOccurrences(of: x[0], with: x[1])
                                }
                                theirs["docProps/core.xml"] = theirs["docProps/core.xml"]?.replacingOccurrences(of: "<cp:lastModifiedBy>Tester<", with: "<cp:lastModifiedBy>Carol Coauthor<")
                                let theirsURL = URL(fileURLWithPath: dir).appendingPathComponent("theirs.docx")
                                try WordFile.write(parts: theirs, media: [], root: proj.root, to: theirsURL)
                                importWord(theirsURL, into: proj)
                            } catch { report["word"] = ["error": "\(error)"]; finish(); return }
                            DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [self] in
                                window.attachedSheet.map { window.endSheet($0) }
                                report["word"] = ["sent": sentURL.path, "mediaCount": (r?["media"] as? [Any])?.count ?? 0]
                                save { _ in DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: finish) }
                            }
                        }
                        return
                    }
                    // DOCNIMBLE_TEST_ARXIV: the arXiv upload of the project
                    if env["DOCNIMBLE_TEST_ARXIV"] != nil, report["arxiv"] == nil, let proj = project {
                        report["arxiv"] = [:]
                        typesetter.run(proj) { [self] _, _, _ in
                            let rep = ArxivExport.make(proj)
                            report["arxiv"] = ["zip": rep.zip?.path ?? "", "files": rep.files, "errors": rep.errors, "warnings": rep.warnings, "builds": rep.builds]
                            finish()
                        }
                        return
                    }
                    if versions, report["versions"] == nil, let proj = project {
                        report["versions"] = [:]
                        let store = VersionStore(root: proj.root)
                        _ = try? store.create(name: "After", author: "Test", main: proj.main, files: snapshot(proj))
                        showVersionHistory(nil)
                        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [self] in
                            guard let h = history else { report["versions"] = ["error": "no history window"]; finish(); return }
                            h.select([1, 2])
                            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [self] in
                                let js = "({ins: [...document.querySelectorAll('.rl-ins')].map(e => e.textContent), del: [...document.querySelectorAll('.rl-del')].map(e => e.textContent), insBlocks: [...document.querySelectorAll('.rl-ins-block')].map(e => e.textContent), delBlocks: [...document.querySelectorAll('.rl-del-block')].map(e => e.textContent), go: RL.go(1)})"
                                h.evaluate(js) { [self] marks in
                                    var v: [String: Any] = ["list": h.versions.map(\.name), "result": h.lastResult ?? [:], "marks": marks ?? NSNull()]
                                    if let before = h.versions.first(where: { $0.name == "Before" }) {
                                        restore(before, confirm: false)
                                        v["afterRestore"] = store.list().map(\.name)
                                    }
                                    report["versions"] = v
                                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.0, execute: finish)
                                }
                            }
                        }
                        return
                    }
                    if let m = testAskedMessage { report["asked"] = m }
                    if let proj = project {
                        var files: [String: String] = [:]
                        for (p, _) in proj.buffers { files[p] = Project.read(proj.url(p)) }
                        report["files"] = files
                        report["dirty"] = proj.dirty
                        report["source"] = source.string
                    }
                    if let d = try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]) {
                        try? d.write(to: URL(fileURLWithPath: out))
                    }
                    closing = true
                    finishClose()
                    _exit(0)          // straight out: a test run has nothing to tidy, and WebKit's teardown can hang
                }
                if (report["script"] as? [String: Any])?["save"] as? Bool == true {
                    // the page's live edits reach the source first
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) {
                        self.save { _ in DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: finish) }
                    }
                } else { finish() }
            }
        }
    }
}
