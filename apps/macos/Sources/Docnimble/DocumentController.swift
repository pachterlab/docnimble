import AppKit
import PDFKit
import UniformTypeIdentifiers
import WebKit

/// A document's window: the sidebar (outline, files), the LaTeX source, the page (or the PDF), and under them the
/// terminal, the messages (the last typesetting run's problems and the app's notes) and git.
///
/// The .tex files are the document. The two panes stay in step as you type: an edit in the source draws the page
/// again a moment later; an edit on the page goes back into the source as LaTeX (latex.js rewrites only the
/// paragraphs edited there). ⌘S writes the edited files. A change on disk (an agent in the terminal) shows in both.
final class DocumentController: NSObject, NSWindowDelegate, NSMenuItemValidation, NSSplitViewDelegate, NSToolbarDelegate {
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
    /// The document's words and characters (from the page), and the selection's (in either pane) when there is one.
    private var counts = (words: 0, chars: 0)
    private var selected: (words: Int, chars: Int)?
    private let empty = EmptyState()
    private var lastMe = DocumentController.me
    private var keys: Any?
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
        get {
            // the agent test is about suggestions, whatever this Mac's setting
            if ProcessInfo.processInfo.environment["DOCNIMBLE_TEST_AGENT"] != nil { return true }
            return UserDefaults.standard.object(forKey: "suggestOutsideEdits") as? Bool ?? true
        }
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
        page.onReveal = { [weak self] file, from, to, at in
            guard let self else { return }
            let path = file.isEmpty ? (self.project?.main ?? "") : file
            // the row of the source the click was in, when it is found there; else the whole block
            if at >= from && at <= to {
                self.showSource(path, range: nil)
                self.source.revealRow(at: at)
            } else {
                self.showSource(path, range: NSRange(location: from, length: max(0, to - from)))
            }
        }
        page.onOutline = { [weak self] items, n, chars in
            self?.sidebar.setOutline(items)
            self?.counts = (n, chars)
            self?.updateCounts()
        }
        page.onSelection = { [weak self] c in self?.selected = c; self?.updateCounts() }
        // a selection on the page selects its LaTeX in the source (the whole file for ⌘A)
        page.onSourceSpan = { [weak self] file, from, to, all in
            guard let self, let proj = self.project else { return }
            let path = all ? proj.main : (file.isEmpty ? proj.main : file)
            guard proj.buffer(path) != nil else { return }
            self.showSource(path, range: nil)
            self.source.select(all ? NSRange(location: 0, length: (self.source.string as NSString).length) : NSRange(location: from, length: max(0, to - from)))
        }
        source.onSelection = { [weak self] text in
            guard let self else { return }
            self.selected = text.map { Self.counts(ofLatex: $0) }
            self.updateCounts()
            // shown on the page too: the paragraphs selected, or the whole page for all of the main file
            let r = self.source.text.selectedRange(), whole = r.length > 0 && r.length == (self.source.string as NSString).length
            let all = whole && self.current == self.project?.main
            self.page.call("DN.selectSource(\(r.length > 0 ? r.location : -1), \(NSMaxRange(r)), \(PageView.js(self.current)), \(all))")
        }
        page.onFont = { [weak self] family in self?.setDocumentFont(family) }
        page.onImage = { [weak self] name, data in self?.addPicture(name: name, data: data) }
        page.onChooseFigure = { [weak self] in self?.chooseFigure() }
        page.onAsk = { [weak self] prompt, noEdit, text, file, from, to in self?.ask(prompt, noEdit: noEdit, text: text, file: file, from: from, to: to) }
        // a new name for comments and suggestions: the page's authors again
        NotificationCenter.default.addObserver(forName: Settings.changed, object: nil, queue: .main) { [weak self] _ in
            guard let self, self.project != nil else { return }
            self.page.call("DN.setOutside(\(Self.suggestsOutsideEdits))")
            guard self.lastMe != Self.me else { return }
            self.lastMe = Self.me
            self.renderPage(keep: true)
        }
        // the formatting shortcuts (⌘B, ⌘I, ...) in the source pane, before the menus take them (⌘, is Settings there)
        keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] e in
            guard let self, e.window === self.window, self.window.firstResponder === self.source.text, self.project != nil,
                  let cmd = Self.shortcut(e) else { return e }
            self.formatSource(cmd)
            return nil
        }
        bottom.git.beforeAction = { [weak self] done in guard let self else { return }; self.save(then: done) }
        bottom.git.afterPull = { [weak self] in self?.checkDisk(); self?.history?.reload() }
        bottom.git.afterCommit = { [weak self] in self?.history?.reload() }
        sidebar.onHeading = { [weak self] i in self?.showPage(); self?.page.call("DN.scrollToOutline(\(i))") }
        sidebar.onFile = { [weak self] path in self?.openInProject(path) }
        pdf.onSource = { [weak self] file, line in self?.showSourceLine(file, line) }
        bottom.messages.onSelect = { [weak self] p in
            guard let self, let f = p.file, let line = p.line, let proj = self.project else { return }
            self.showSourceLine(proj.url(f), line)
        }

        let save = NSButton(title: "Save", target: self, action: #selector(save(_:)))
        // the page looks like the PDF, so the header saves one rather than showing it; the typeset PDF is a View
        // menu item away (⌘T), for a last look or a LaTeX error
        let typeset = NSButton(title: "Save PDF…", target: self, action: #selector(exportPDF(_:)))
        for b in [save, typeset] { b.bezelStyle = .inline; b.controlSize = .small; b.font = Theme.font(11, .medium) }
        typeset.contentTintColor = Theme.accent
        typeset.toolTip = "Typeset with LaTeX and save the PDF where you choose (⇧⌘P)"
        save.toolTip = "Write the edits to the .tex files (⌘S)"
        view.target = self; view.action = #selector(switchView)
        view.selectedSegment = 0; view.controlSize = .small; view.font = Theme.font(11)
        // only while the typeset PDF is shown: the way back to the page
        view.isHidden = true
        for l in [status, words] {
            l.font = Theme.font(11); l.textColor = .secondaryLabelColor
            // they give way (truncated) before the buttons do, in a narrow pane
            l.lineBreakMode = .byTruncatingTail
            l.setContentCompressionResistancePriority(.defaultLow - 10, for: .horizontal)
        }
        spinner.style = .spinning; spinner.controlSize = .small; spinner.isDisplayedWhenStopped = false
        let versions = barButton("clock.arrow.circlepath", "Version history: named versions, and what changed between them (⌥⇧⌘H)", self, #selector(showVersionHistory(_:)))
        for v in [words, status, spinner, versions, save, typeset] { pageHeader.items.addArrangedSubview(v) }
        pageHeader.title.isHidden = true
        pageHeader.addSubview(view)
        view.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([view.leadingAnchor.constraint(equalTo: pageHeader.leadingAnchor, constant: 8),
                                     view.centerYAnchor.constraint(equalTo: pageHeader.centerYAnchor)])
        // zoom: the page and the source each have their own (View ▸ Zoom In/Out/Actual Size act on the one in use)
        for v in zoomControls(page: true).reversed() { pageHeader.items.insertArrangedSubview(v, at: 0) }
        for v in zoomControls(page: false) { sourceHeader.items.addArrangedSubview(v) }
        updateZoomLabels()
        NotificationCenter.default.addObserver(forName: Highlighter.sizeChanged, object: nil, queue: .main) { [weak self] _ in self?.updateZoomLabels() }
        sourceHeader.items.addArrangedSubview(barButton("arrow.right.circle", "Show this place on the page (⌘J)", self, #selector(revealInPage(_:))))
        sourceHeader.items.addArrangedSubview(barButton("doc.viewfinder", "Show this place in the PDF (⌥⌘J)", self, #selector(revealInPDF(_:))))
        // each pane can be put away, the other then having the room (the toolbar's buttons and the View menu bring it back)
        sourceHeader.items.addArrangedSubview(barButton("xmark", "Hide the source (⌃⌘1)", self, #selector(toggleSourcePane(_:))))
        pageHeader.items.addArrangedSubview(barButton("xmark", "Hide the page (⌃⌘2)", self, #selector(togglePagePane(_:))))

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
        empty.translatesAutoresizingMaskIntoConstraints = false
        pageBox.addSubview(empty)
        NSLayoutConstraint.activate([empty.leadingAnchor.constraint(equalTo: pageBox.leadingAnchor), empty.trailingAnchor.constraint(equalTo: pageBox.trailingAnchor),
                                     empty.topAnchor.constraint(equalTo: pageBox.topAnchor), empty.bottomAnchor.constraint(equalTo: pageBox.bottomAnchor)])
        empty.open.target = self; empty.open.action = #selector(openDocument(_:))
        empty.new.target = self; empty.new.action = #selector(newDocument(_:))
        let right = column(pageHeader, pageBox)
        panes.isVertical = true
        panes.dividerStyle = .thin
        for v in [side, left, right] { panes.addArrangedSubview(v) }
        panes.delegate = self
        panes.setHoldingPriority(.defaultLow + 2, forSubviewAt: 0)
        outer.isVertical = false
        outer.dividerStyle = .thin
        outer.addArrangedSubview(panes); outer.addArrangedSubview(bottom)
        outer.delegate = self
        outer.setHoldingPriority(.defaultLow - 1, forSubviewAt: 0)
        outer.setHoldingPriority(.defaultLow + 1, forSubviewAt: 1)
        bottom.heightAnchor.constraint(greaterThanOrEqualToConstant: 28).isActive = true
        leftMin = left.widthAnchor.constraint(greaterThanOrEqualToConstant: 260)
        rightMin = right.widthAnchor.constraint(greaterThanOrEqualToConstant: 380)
        leftMin.isActive = true; rightMin.isActive = true
        leftColumn = left; rightColumn = right
        // the toolbar: each pane's zoom, and buttons to show or hide it
        let bar = NSToolbar(identifier: "DocnimbleToolbar")
        bar.delegate = self
        bar.displayMode = .iconOnly
        bar.allowsUserCustomization = false
        w.toolbar = bar
        w.toolbarStyle = .unified
        w.contentView = outer
        w.setFrameAutosaveName("DocnimbleWindow")
        if !w.setFrameUsingName("DocnimbleWindow") { w.center() }
        updateEdited()
        sendFonts()
    }

    /// The font menu on the page: the installed fonts now, Office's once they are read.
    private func sendFonts() {
        page.setFonts(installed: Fonts.installed(), office: [])
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let office = Fonts.office().keys.sorted()
            DispatchQueue.main.async {
                let have = Set(Fonts.installed())
                self?.page.setFonts(installed: Fonts.installed(), office: office.filter { !have.contains($0) })
            }
        }
    }

    /// The document's font, from the page's font menu: \setmainfont in the main file ("" for LaTeX's own). One of
    /// Office's fonts is installed first, when the user agrees.
    private func setDocumentFont(_ family: String) {
        guard let proj = project else { return }
        let apply = { [self] in
            page.flush { [self] files in
                if let files { pageEdited(files) }
                guard let b = proj.buffers[proj.main] else { return }
                let t = Fonts.setting(b.text, to: family)
                guard t != b.text else { return }
                b.text = t
                if current == proj.main { source.setText(t) }
                renderPage(keep: true)
                updateEdited()
                note(family.isEmpty ? "The document is in LaTeX's own font again" : "The document's font is \(family) (fontspec; it typesets with LuaLaTeX)")
            }
        }
        guard let files = Fonts.office()[family], !Fonts.installed().contains(family) else { apply(); return }
        let a = NSAlert()
        a.messageText = "Install \(family)?"
        a.informativeText = "\(family) comes with Microsoft Office, which keeps it to itself. To set the document in it, on the page and in the PDF, Docnimble copies its \(files.count) file\(files.count == 1 ? "" : "s") to your Fonts folder (~/Library/Fonts), where every app can use it.\n\nCo-authors need \(family) installed too to typeset the document."
        a.addButton(withTitle: "Install"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window) { [self] r in
            guard r == .alertFirstButtonReturn else { renderPage(keep: true); return }
            do {
                let n = try Fonts.install(family)
                bottom.note("Installed \(family) (\(n) file\(n == 1 ? "" : "s")) in " + Fonts.userFolder.path)
                // the font menu again, once the system has the new font
                DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.sendFonts() }
                apply()
            } catch { alert("Couldn't install \(family)", error.localizedDescription) }
        }
    }

    /// Where the terminal starts when it opens: the bottom fifth of the window.
    private static let terminalTop: CGFloat = 0.8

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

    private var placed = false
    /// The split views placed (sizes they report after this are the user's, and kept).
    private var laidOut = false

    func showWindow() {
        window.makeKeyAndOrderFront(nil)
        guard !placed else { return }
        placed = true
        place(tries: 30)
    }

    // The sizes of the panes, kept by Docnimble (an NSSplitView's autosave doesn't reliably come back): the terminal's
    // share of the window's height (a fifth at first), the sidebar's width, and the source's share of the panes.
    private static var layout: (terminal: CGFloat, sidebar: CGFloat, source: CGFloat) {
        let d = UserDefaults.standard
        let t = d.double(forKey: "layout.terminal"), w = d.double(forKey: "layout.sidebar"), s = d.double(forKey: "layout.source")
        return (t > 0.05 && t < 0.9 ? t : 1 - terminalTop, d.object(forKey: "layout.sidebar") == nil ? 190 : w, s > 0.1 && s < 0.9 ? s : 0.42)
    }

    /// The split views take a position only once they have laid themselves out in the window shown, a moment after it
    /// appears: tried again until they do.
    private func place(tries: Int) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [self] in
            let l = Self.layout
            window.contentView?.layoutSubtreeIfNeeded()
            panes.setPosition(l.sidebar, ofDividerAt: 0)
            panes.setPosition(l.sidebar + (panes.bounds.width - l.sidebar) * l.source, ofDividerAt: 1)
            outer.setPosition(outer.bounds.height * (1 - l.terminal), ofDividerAt: 0)
            outer.layoutSubtreeIfNeeded()
            let done = abs(panes.arrangedSubviews[0].frame.width - l.sidebar) < 2 && abs(bottom.frame.height - outer.bounds.height * l.terminal) < 3
            if done || tries <= 1 { laidOut = true } else { place(tries: tries - 1) }
        }
    }

    /// A divider dragged (or the window resized): its sizes, for the next window.
    func splitViewDidResizeSubviews(_ n: Notification) {
        guard laidOut, window.isVisible, outer.bounds.height > 100, panes.bounds.width > 100 else { return }
        let d = UserDefaults.standard
        // a terminal closed (⌃`) keeps the size it had open
        if bottom.frame.height >= 60 { d.set(bottom.frame.height / outer.bounds.height, forKey: "layout.terminal") }
        let side = panes.arrangedSubviews[0].frame.width, src = panes.arrangedSubviews[1].frame.width
        d.set(side, forKey: "layout.sidebar")
        // (not while one of the source and the page is put away)
        if panes.bounds.width - side > 100, !leftColumn.isHidden, !rightColumn.isHidden { d.set(src / (panes.bounds.width - side), forKey: "layout.source") }
    }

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
        empty.isHidden = true
        if Settings.startAgent { terminal.startAgentSoon() }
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
        if let k = keys { NSEvent.removeMonitor(k); keys = nil }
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
                    note("Named the version “\(v.name)”")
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
                note("Restored “\(v.name)”")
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
            note("Asked \(terminal.agentName): " + prompt)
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
            note(n + direct.count == 0 ? "\(who) changed " + changed.keys.sorted().joined(separator: ", ")
                : "\(who)'s edits: \(n) suggestion\(n == 1 ? "" : "s")" + (direct.isEmpty ? "" : ", " + direct.joined(separator: "; ")))
            let skipped = r["skipped"] as? [String] ?? []
            if !skipped.isEmpty { note("\(who)'s edits not shown as suggestions (taken as they are): " + skipped.joined(separator: "; "), level: .warning) }
        }
    }

    /// ✦ Ask (⇧⌘A): about the selection on the page, or in the source when the source pane has the focus.
    @objc func askAgent(_ sender: Any?) {
        guard let proj = project else { return }
        guard window.firstResponder === source.text else { page.call("DN.exec('ask')"); return }
        let ns = source.string as NSString
        var r = source.text.selectedRange()
        // nothing selected: the paragraph the caret is in
        if r.length == 0 {
            let before = ns.range(of: "\n\n", options: .backwards, range: NSRange(location: 0, length: r.location))
            let after = ns.range(of: "\n\n", options: [], range: NSRange(location: r.location, length: ns.length - r.location))
            let a = before.location == NSNotFound ? 0 : NSMaxRange(before)
            r = NSRange(location: a, length: (after.location == NSNotFound ? ns.length : after.location) - a)
        }
        let text = ns.substring(with: r).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        let path = current
        AskPopover.show(near: source.text, range: r) { [weak self] prompt, noEdit in
            guard let self, self.project === proj else { return }
            self.ask(prompt, noEdit: noEdit, text: text, file: path, from: r.location, to: NSMaxRange(r))
        }
    }

    /// Insert ▸ …: at the caret in the source when it has the focus, else on the page (shown first). Pictures,
    /// tables and special characters, which have their own popovers, go on the page.
    @objc func insert(_ sender: NSMenuItem) {
        guard let kind = sender.representedObject as? String else { return }
        if window.firstResponder === source.text, !["figure", "table", "chars"].contains(kind) { formatSource(kind); return }
        showPage()
        page.focus()
        page.call("DN.insert(\(PageView.js(kind)))")
    }

    /// Format ▸ …: the selection on the page, or in the source.
    @objc func format(_ sender: NSMenuItem) {
        guard let cmd = sender.representedObject as? String else { return }
        if window.firstResponder === source.text { formatSource(cmd) } else { page.focus(); page.call("DN.exec(\(PageView.js(cmd)))") }
    }

    /// The page's shortcuts (editor.js), by key: the command for a key press, nil for any other.
    static func shortcut(_ e: NSEvent) -> String? {
        let f = e.modifierFlags.intersection(.deviceIndependentFlagsMask)
        guard f.contains(.command), !f.contains(.control) else { return nil }
        let k = e.charactersIgnoringModifiers?.lowercased() ?? ""
        if f.contains(.option) { return ["m": "comment", "f": "footnote"][k] ?? (e.keyCode == 46 ? "comment" : e.keyCode == 3 ? "footnote" : nil) }
        // with Shift, 7 and 8 come as & and *: by key code
        if f.contains(.shift) { return ["x": "strikeThrough", "m": "equation"][k] ?? [26: "insertOrderedList", 28: "insertUnorderedList"][e.keyCode] }
        return ["b": "bold", "i": "italic", "u": "underline", ".": "superscript", ",": "subscript", "k": "link", "m": "math"][k]
    }

    /// A formatting command or an Insert item on the selected LaTeX (⌘B again on \textbf{…} takes it off).
    func formatSource(_ cmd: String) {
        let wraps: [String: (String, String, String)] = [
            "bold": ("\\textbf{", "}", ""), "italic": ("\\textit{", "}", ""), "underline": ("\\underline{", "}", ""),
            "strikeThrough": ("\\sout{", "}", ""), "superscript": ("\\textsuperscript{", "}", ""), "subscript": ("\\textsubscript{", "}", ""),
            "mono": ("\\texttt{", "}", ""), "math": ("$", "$", "x"), "footnote": ("\\footnote{", "}", "Footnote."),
            "link": ("\\href{https://}{", "}", "link text"), "cite": ("\\cite{", "}", "key"), "ref": ("\\ref{", "}", "label"),
            "comment": ("\\highlight[comment={Comment.}]{", "}", ""),
        ]
        let envs: [String: (String, String, String)] = [
            "equation": ("equation", "", ""), "insertUnorderedList": ("itemize", "Item.", "\\item "), "insertOrderedList": ("enumerate", "Item.", "\\item "),
            "quote": ("quote", "Quotation.", ""), "code": ("verbatim", "code", ""), "theorem": ("theorem", "Statement.", ""),
            "lemma": ("lemma", "Statement.", ""), "definition": ("definition", "Definition.", ""), "proof": ("proof", "Proof.", ""),
        ]
        let lines = ["hrule": "\\hrule\n", "pagebreak": "\\newpage\n", "toc": "\\tableofcontents\n"]
        if let w = wraps[cmd] {
            source.wrap(w.0, w.1, placeholder: w.2)
            // the package a command needs (the page adds them for its own edits)
            if let pkg = ["strikeThrough": ("ulem", "\\usepackage[normalem]{ulem}"), "link": ("hyperref", "\\usepackage{hyperref}"),
                          "comment": ("changes", "\\usepackage{changes}")][cmd] { usePackage(pkg.0, pkg.1) }
        } else if let e = envs[cmd] { source.environment(e.0, placeholder: e.1, item: e.2) }
        else if let l = lines[cmd] { source.insert(l) }
        else if cmd == "date" { source.insert(Date().formatted(date: .long, time: .omitted)) }
        else if cmd == "removeFormat" {
            let r = source.text.selectedRange()
            let plain = (source.string as NSString).substring(with: r)
                .replacingOccurrences(of: #"\\(textbf|textit|emph|underline|sout|texttt|textsuperscript|textsubscript)\{([^{}]*)\}"#, with: "$2", options: .regularExpression)
            source.text.insertText(plain, replacementRange: r)
        }
    }

    /// `\usepackage` for a package the main file doesn't load yet, after its last \usepackage.
    private func usePackage(_ name: String, _ line: String) {
        guard let proj = project, let b = proj.buffers[proj.main] else { return }
        let t = b.text
        guard t.range(of: #"\\usepackage(\[[^\]]*\])?\{[^}]*\b"# + name + #"\b"#, options: .regularExpression) == nil,
              let begin = t.range(of: "\\begin{document}") else { return }
        let pre = t[..<begin.lowerBound]
        let at = pre.range(of: #"\\usepackage[^\n]*\n"#, options: [.regularExpression, .backwards])?.upperBound ?? begin.lowerBound
        let offset = t.utf16.distance(from: t.startIndex, to: at)
        if current == proj.main {
            // through the source pane, so it is undone with the edit and the selection stays put
            let keep = source.text.selectedRange()
            source.text.insertText(line + "\n", replacementRange: NSRange(location: offset, length: 0))
            let n = (line as NSString).length + 1
            source.text.setSelectedRange(keep.location >= offset ? NSRange(location: keep.location + n, length: keep.length) : keep)
        } else {
            b.text = String(t[..<at]) + line + "\n" + String(t[at...])
            updateEdited()
        }
    }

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
                let font = Fonts.forWord(Fonts.main(of: proj.buffers[proj.main]?.text ?? "")) ?? ""
                page.request("DN.exportWord(opts)", ["opts": ["id": id, "title": window.title, "author": Self.me["name"] ?? "", "date": iso, "font": font]]) { [self] r, err in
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
                            note("Exported " + url.path)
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
                note("Imported \(url.lastPathComponent): \(n) suggestion\(n == 1 ? "" : "s") from \(who)")
                if !skipped.isEmpty { bottom.note("Not brought over from \(url.lastPathComponent): " + skipped.joined(separator: "; "), level: .warning) }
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
            note("Made \(target.lastPathComponent) from \(url.lastPathComponent)")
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
                        note(rep.zip == nil ? "Couldn't make the arXiv upload" : "Made the arXiv upload " + (rep.zip?.path ?? ""), level: rep.zip == nil ? .error : .info)
                        for e in rep.errors { bottom.note("arXiv: " + e, level: .error) }
                        for w in rep.warnings { bottom.note("arXiv: " + w, level: .warning) }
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

    /// File ▸ Export as PDF: typeset, and save a copy of the PDF where it is asked for (beside the document by default).
    @objc func exportPDF(_ sender: Any?) {
        guard let proj = project else { return }
        let built = proj.mainURL.deletingPathExtension().appendingPathExtension("pdf")
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.pdf]
        panel.nameFieldStringValue = built.lastPathComponent
        panel.directoryURL = proj.root
        panel.message = "LaTeX typesets the document, and the PDF is saved here."
        panel.beginSheetModal(for: window) { [self] r in
            guard r == .OK, let url = panel.url else { return }
            save { [self] ok in
                guard ok else { return }
                runTypeset { [self] pdfURL, failed in
                    guard let made = pdfURL, !failed else {
                        alert("The PDF wasn't saved", "LaTeX couldn't typeset the document. Its errors are under Messages.")
                        return
                    }
                    do {
                        if made.standardizedFileURL != url.standardizedFileURL {
                            if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
                            try FileManager.default.copyItem(at: made, to: url)
                        }
                        bottom.note("Saved " + url.path)
                        status.stringValue = "Saved " + url.lastPathComponent
                    } catch {
                        alert("The PDF wasn't saved", error.localizedDescription)
                    }
                }
            }
        }
    }

    /// Typeset; `then` gets the PDF (nil when none was made) and whether LaTeX found errors or stopped.
    private func runTypeset(show: Bool = false, then: ((URL?, Bool) -> Void)? = nil) {
        guard let proj = project, !typesetter.isRunning else { return }
        spinner.startAnimation(nil)
        status.stringValue = "Typesetting…"
        let started = Date()
        typesetter.run(proj) { [self] pdfURL, found, failure in
            spinner.stopAnimation(nil)
            problems = found
            bottom.setProblems(found)
            source.marks = marks(for: current)
            updateEdited()
            if let u = pdfURL { pdf.show(u); if show { showPDF() } }
            let errors = found.filter { $0.level == .error }, warnings = found.filter { $0.level == .warning }.count
            let secs = String(format: "%.1f s", Date().timeIntervalSince(started))
            if let u = pdfURL {
                let pages = PDFDocument(url: u)?.pageCount ?? 0
                let with = [errors.isEmpty ? nil : "\(errors.count) error\(errors.count == 1 ? "" : "s")",
                            warnings == 0 ? nil : "\(warnings) warning\(warnings == 1 ? "" : "s")"].compactMap { $0 }
                bottom.note("Typeset \(u.lastPathComponent): \(pages) page\(pages == 1 ? "" : "s") in \(secs)"
                            + (with.isEmpty ? "" : ", with " + with.joined(separator: " and ")))
            }
            if !errors.isEmpty {
                status.stringValue = errors.count == 1 ? "1 error" : "\(errors.count) errors"
                showMessages()
            } else if let failure {
                bottom.note("LaTeX stopped: " + (failure.split(separator: "\n").last.map(String.init) ?? failure), level: .error)
                alert("LaTeX stopped", failure)
            }
            then?(pdfURL, !errors.isEmpty || failure != nil)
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
    private func showPDF() { view.isHidden = false; view.selectedSegment = 1; page.isHidden = true; pdf.isHidden = false }
    private func showPage() { view.selectedSegment = 0; view.isHidden = true; pdf.isHidden = true; page.isHidden = false }
    @objc func showPageView(_ sender: Any?) { showPage() }

    // MARK: zoom

    /// The page's zoom: 1 is the paper as wide as the pane. Kept between launches, the same in every window.
    static let pageZooms: [Double] = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]
    static var pageZoom: Double {
        get { let v = UserDefaults.standard.double(forKey: "zoom.page"); return v >= 0.25 && v <= 4 ? v : 1 }
        set { UserDefaults.standard.set(newValue, forKey: "zoom.page") }
    }
    // the zoom's percentage, in each place the zoom buttons are (the pane's header, the window's toolbar)
    private var pageZoomLabels: [NSButton] = []
    private var sourceZoomLabels: [NSButton] = []

    /// Zoom out, the size (click: back to 100%), zoom in.
    private func zoomControls(page: Bool) -> [NSView] {
        let what = page ? "the page" : "the source"
        let out = barButton("minus.magnifyingglass", "Zoom out \(what)", self, page ? #selector(pageZoomOut(_:)) : #selector(sourceZoomOut(_:)))
        let into = barButton("plus.magnifyingglass", "Zoom in \(what)", self, page ? #selector(pageZoomIn(_:)) : #selector(sourceZoomIn(_:)))
        let label = NSButton(title: "100%", target: nil, action: nil)
        if page { pageZoomLabels.append(label) } else { sourceZoomLabels.append(label) }
        label.isBordered = false
        label.font = .monospacedDigitSystemFont(ofSize: 11, weight: .regular)
        label.contentTintColor = Theme.ink(0.6)
        label.target = self
        label.action = page ? #selector(pageActualSize(_:)) : #selector(sourceActualSize(_:))
        label.toolTip = "Back to 100% (\(what))"
        label.widthAnchor.constraint(equalToConstant: 38).isActive = true
        return [out, label, into]
    }

    private func updateZoomLabels() {
        for l in pageZoomLabels { l.title = "\(Int((Self.pageZoom * 100).rounded()))%" }
        for l in sourceZoomLabels { l.title = "\(Int((Highlighter.size / Highlighter.defaultSize * 100).rounded()))%" }
    }

    private func zoomPage(_ step: Int) {
        let now = Self.pageZoom
        if step == 0 { Self.pageZoom = 1 }
        else if step > 0 { Self.pageZoom = Self.pageZooms.first { $0 > now + 0.001 } ?? now }
        else { Self.pageZoom = Self.pageZooms.last { $0 < now - 0.001 } ?? now }
        page.setZoom(Self.pageZoom)
        updateZoomLabels()
    }

    private func zoomSource(_ step: Int) {
        Highlighter.zoom(step)
        updateZoomLabels()
    }

    @objc func pageZoomIn(_ sender: Any?) { zoomPage(1) }
    @objc func pageZoomOut(_ sender: Any?) { zoomPage(-1) }
    @objc func pageActualSize(_ sender: Any?) { zoomPage(0) }
    @objc func sourceZoomIn(_ sender: Any?) { zoomSource(1) }
    @objc func sourceZoomOut(_ sender: Any?) { zoomSource(-1) }
    @objc func sourceActualSize(_ sender: Any?) { zoomSource(0) }

    /// View ▸ Zoom In, Zoom Out, Actual Size: the source when it has the keyboard, else the page.
    private var sourceHasFocus: Bool { window.firstResponder === source.text }
    @objc func zoomIn(_ sender: Any?) { if sourceHasFocus { zoomSource(1) } else { zoomPage(1) } }
    @objc func zoomOut(_ sender: Any?) { if sourceHasFocus { zoomSource(-1) } else { zoomPage(-1) } }
    @objc func actualSize(_ sender: Any?) { if sourceHasFocus { zoomSource(0) } else { zoomPage(0) } }

    @objc func revealInPage(_ sender: Any?) { showPage(); page.reveal(source.text.selectedRange().location, file: current) }

    @objc func revealInPDF(_ sender: Any?) {
        guard let proj = project else { return }
        showPDF()
        pdf.reveal(file: proj.url(current), line: source.line(at: source.text.selectedRange().location))
    }

    /// The Messages tab, opened when the panel is closed.
    private func showMessages() {
        bottom.show(tab: 1)
        if outer.isSubviewCollapsed(bottom) || bottom.frame.height < 60 { outer.setPosition(outer.bounds.height * (1 - Self.layout.terminal), ofDividerAt: 0) }
    }

    @objc func showMessages(_ sender: Any?) { showMessages() }

    /// A note in the header and in the Messages tab.
    private func note(_ text: String, level: Problem.Level = .info) {
        status.stringValue = text.count > 60 ? String(text.prefix(57)) + "…" : text
        bottom.note(text, level: level)
    }

    /// "1,234 words · 7,890 characters", or the selection's of the document's.
    private func updateCounts() {
        func n(_ x: Int, _ one: String) -> String { x == 1 ? "1 " + one : x.formatted() + " " + one + "s" }
        if let s = selected, s.chars > 0 {
            words.stringValue = "\(s.words.formatted()) of \(n(counts.words, "word")) · \(s.chars.formatted()) of \(n(counts.chars, "character"))"
        } else {
            words.stringValue = project == nil ? "" : n(counts.words, "word") + " · " + n(counts.chars, "character")
        }
        words.toolTip = "Words and characters (with spaces) in the text, not counting maths, comments or LaTeX commands. Select text in either pane to count it."
    }

    /// Words and characters in a stretch of LaTeX source, about as the page counts them: without comments, commands
    /// and maths.
    static func counts(ofLatex s: String) -> (words: Int, chars: Int) {
        var t = s.replacingOccurrences(of: #"(?<!\\)%[^\n]*"#, with: "", options: .regularExpression)
        t = t.replacingOccurrences(of: #"\$\$[\s\S]*?\$\$|\$[^$]*\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)"#, with: " ", options: .regularExpression)
        t = t.replacingOccurrences(of: #"\\(begin|end|label|ref|eqref|cite[a-z]*|includegraphics|input|include|usepackage|documentclass)\*?(\[[^\]]*\])?(\{[^}]*\})?"#, with: " ", options: .regularExpression)
        t = t.replacingOccurrences(of: #"\\[A-Za-z@]+\*?"#, with: " ", options: .regularExpression)
        t = t.replacingOccurrences(of: #"[{}\[\]~\\]"#, with: " ", options: .regularExpression)
        let words = t.components(separatedBy: .whitespacesAndNewlines).filter { $0.rangeOfCharacter(from: .alphanumerics) != nil }.count
        let chars = t.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ").count
        return (words, chars)
    }

    @objc func toggleTerminal(_ sender: Any?) {
        let collapsed = outer.isSubviewCollapsed(bottom) || bottom.frame.height < 30
        outer.setPosition(collapsed ? outer.bounds.height * (1 - Self.layout.terminal) : outer.bounds.height, ofDividerAt: 0)
        if collapsed { terminal.focus() }
    }

    // MARK: The source and the page, shown or put away

    private var leftColumn: NSView!, rightColumn: NSView!
    private var leftMin: NSLayoutConstraint!, rightMin: NSLayoutConstraint!
    private let sourceToggle = NSButton(), pageToggle = NSButton()

    @objc func toggleSourcePane(_ sender: Any?) { showPane(source: true, leftColumn.isHidden) }
    @objc func togglePagePane(_ sender: Any?) { showPane(source: false, rightColumn.isHidden) }

    /// Show or hide the source (or the page). One of them is always shown: hiding the last shows the other.
    private func showPane(source isSource: Bool, _ shown: Bool) {
        let col: NSView = isSource ? leftColumn : rightColumn, other: NSView = isSource ? rightColumn : leftColumn
        if !shown && other.isHidden { showPane(source: !isSource, true) }
        (isSource ? leftMin : rightMin).isActive = shown
        col.isHidden = !shown
        panes.adjustSubviews()
        if shown && !other.isHidden {
            // the share they had
            let side = panes.arrangedSubviews[0].frame.width
            panes.setPosition(side + (panes.bounds.width - side) * Self.layout.source, ofDividerAt: 1)
        }
        if shown && !isSource { page.focus() }
        updatePaneToggles()
    }

    private func updatePaneToggles() {
        for (b, hidden, name, symbol) in [(sourceToggle, leftColumn.isHidden, "source", "sidebar.left"), (pageToggle, rightColumn.isHidden, "page", "sidebar.right")] {
            b.image = NSImage(systemSymbolName: symbol, accessibilityDescription: name)
            b.contentTintColor = hidden ? Theme.ink(0.35) : Theme.accent
            b.toolTip = (hidden ? "Show the " : "Hide the ") + name + (name == "source" ? " (⌃⌘1)" : " (⌃⌘2)")
        }
    }

    // MARK: The toolbar

    private static let sourceBarItem = NSToolbarItem.Identifier("source"), pageBarItem = NSToolbarItem.Identifier("page")

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { [Self.sourceBarItem, .flexibleSpace, Self.pageBarItem] }
    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { toolbarDefaultItemIdentifiers(toolbar) }

    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier, willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        let isSource = id == Self.sourceBarItem
        guard isSource || id == Self.pageBarItem else { return nil }
        let toggle = isSource ? sourceToggle : pageToggle
        toggle.isBordered = false
        toggle.target = self
        toggle.action = isSource ? #selector(toggleSourcePane(_:)) : #selector(togglePagePane(_:))
        toggle.symbolConfiguration = .init(pointSize: 14, weight: .regular)
        let label = NSTextField(labelWithString: isSource ? "Source" : "Page")
        label.font = Theme.font(11, .medium); label.textColor = .secondaryLabelColor
        let zoom = zoomControls(page: !isSource)
        for case let b as NSButton in zoom where b.image != nil { b.symbolConfiguration = .init(pointSize: 13, weight: .regular) }
        let views: [NSView] = isSource ? [toggle, label] + zoom : [label] + zoom + [toggle]
        let stack = NSStackView(views: views)
        stack.spacing = 8; stack.alignment = .centerY
        let item = NSToolbarItem(itemIdentifier: id)
        item.view = stack
        item.label = isSource ? "Source" : "Page"
        updateZoomLabels()
        updatePaneToggles()
        return item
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

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(save(_:)), #selector(typeset(_:)), #selector(exportPDF(_:)), #selector(revert(_:)), #selector(showInFinder(_:)),
             #selector(revealInPage(_:)), #selector(revealInPDF(_:)), #selector(toggleSuggesting(_:)),
             #selector(nameVersion(_:)), #selector(showVersionHistory(_:)), #selector(exportWord(_:)), #selector(importWord(_:)),
             #selector(exportArxiv(_:)), #selector(switchTemplate(_:)), #selector(askAgent(_:)), #selector(insert(_:)), #selector(format(_:)):
            return project != nil
        case #selector(toggleSourcePane(_:)): item.title = leftColumn.isHidden ? "Show Source" : "Hide Source"; return true
        case #selector(togglePagePane(_:)): item.title = rightColumn.isHidden ? "Show Page Pane" : "Hide Page Pane"; return true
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

    /// DOCNIMBLE_TEST_SNAPSHOT=<dir>: the window (window.png, with the page drawn in) and the settings
    /// (settings.png) as pictures, then quit. For looking at the layout without a screen recording permission.
    func snapshotForTest(to dir: URL) {
        func png(_ v: NSView, _ name: String, page: NSImage? = nil, at: NSRect = .zero) {
            guard let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) else { return }
            v.cacheDisplay(in: v.bounds, to: rep)
            let img = NSImage(size: v.bounds.size)
            img.addRepresentation(rep)
            if let page {
                img.lockFocus(); page.draw(in: at); img.unlockFocus()
            }
            if let t = img.tiffRepresentation, let b = NSBitmapImageRep(data: t), let d = b.representation(using: .png, properties: [:]) {
                try? d.write(to: dir.appendingPathComponent(name))
            }
        }
        guard let content = window.contentView else { return }
        let target = page.isHidden || project == nil ? nil : page.web
        let finish = { (shot: NSImage?) in
            let at = target.map { $0.convert($0.bounds, to: content) } ?? .zero
            png(content, "window.png", page: shot, at: at)
            SettingsWindow.show()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                if let s = SettingsWindow.shared?.window.contentView { png(s, "settings.png") }
                _exit(0)
            }
        }
        if let target { target.takeSnapshot(with: nil) { img, _ in finish(img) } } else { finish(nil) }
    }

    /// DOCNIMBLE_TEST=<results.json> DOCNIMBLE_TEST_SCRIPT=<script.js>: run the script in the page once the
    /// document is drawn (an async function body; it returns {save, ...}), save when it asks, write the results and
    /// the project's files, and quit.
    private func runTestIfAsked() {
        let env = ProcessInfo.processInfo.environment
        guard let out = env["DOCNIMBLE_TEST"], let scriptPath = env["DOCNIMBLE_TEST_SCRIPT"],
              let script = try? String(contentsOfFile: scriptPath, encoding: .utf8) else { return }
        // DOCNIMBLE_TEST_VERSIONS: name a version before the script and one after, compare them, restore the first
        let versions = env["DOCNIMBLE_TEST_VERSIONS"] != nil
        // DOCNIMBLE_TEST_TOOLS=<dir>: the header's counts, the messages after typesetting, an Office font installed (to
        // DOCNIMBLE_TEST_FONTS_DIR), and the redline of the script's edits saved in <dir> as a PDF, a .docx and a .tex
        let tools = env["DOCNIMBLE_TEST_TOOLS"]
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
            if versions || tools != nil, let proj = project { _ = try? VersionStore(root: proj.root).create(name: "Before", author: "Test", main: proj.main, files: snapshot(proj)) }
            page.web.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { [self] result in
                var report: [String: Any] = [:]
                switch result {
                case .success(let v): report["script"] = v
                case .failure(let e): report["error"] = "\(e)"
                }
                // the header's counts as the script left the page (with its selection)
                if tools != nil { report["header"] = words.stringValue }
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
                    // DOCNIMBLE_TEST_TOOLS: shortcuts as the keyboard sends them, in the source on words, then on the page
                    if tools != nil, report["keys"] == nil {
                        var keys: [String: Any] = [:]
                        report["keys"] = keys
                        func key(_ c: String, _ code: UInt16, _ f: NSEvent.ModifierFlags) {
                            if let e = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: f, timestamp: 0, windowNumber: window.windowNumber,
                                                        context: nil, characters: c, charactersIgnoringModifiers: c, isARepeat: false, keyCode: code) { NSApp.sendEvent(e) }
                        }
                        func selectWord(_ w: String) {
                            window.makeFirstResponder(source.text)
                            source.text.setSelectedRange((source.string as NSString).range(of: w))
                        }
                        selectWord("estimator"); key("b", 11, .command)
                        keys["bold"] = source.string.contains("\\textbf{estimator}")
                        key("b", 11, .command)
                        keys["boldOff"] = !source.string.contains("\\textbf{estimator}") && source.string.contains("simple} estimator")
                        selectWord("behaves"); key("i", 34, .command)
                        keys["italic"] = source.string.contains("\\textit{behaves}")
                        selectWord("The draws are independent."); key("*", 28, [.command, .shift])
                        keys["list"] = source.string.contains("\\begin{itemize}\n  \\item The draws are independent.\n\\end{itemize}")
                        selectWord("variance is"); key(",", 43, .command)
                        keys["subscript"] = source.string.contains("\\textsubscript{variance is}")
                        keys["settingsNotOpened"] = SettingsWindow.shared?.window.isVisible != true
                        renderPage(keep: false)
                        let pick = "(t, caret) => { const w = document.createTreeWalker(document.getElementById('page'), NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { const i = n.data.indexOf(t); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, caret ? i : i + t.length); getSelection().removeAllRanges(); getSelection().addRange(r); document.getElementById('page').focus(); return true; } } return false; }"
                        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [self] in
                            window.makeFirstResponder(page.web)
                            page.call("(\(pick))('distribution', false)") { [self] _ in
                                key("i", 34, .command)
                                page.call("window.__keys = []; document.addEventListener('keydown', e => window.__keys.push(e.key + '/' + e.code), true); (\(pick))('Some', true)") { [self] _ in
                                    key("&", 26, [.command, .shift])
                                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
                                        page.call("[!!Array.from(document.querySelectorAll('#page i, #page em')).find(e => e.textContent === 'distribution'), Array.from(document.querySelectorAll('#page ol li')).some(l => l.textContent.startsWith('Some')), window.__keys.join(' ')]") { v in
                                            let r = (v as? [Any] ?? []).compactMap { $0 as? Bool }
                                            keys["pageKeysSeen"] = (v as? [Any])?.last ?? ""
                                            keys["pageItalic"] = r.first ?? false
                                            keys["pageNumbered"] = r.count > 1 ? r[1] : false
                                            report["keys"] = keys
                                            self.save { _ in finish() }
                                        }
                                    }
                                }
                            }
                        }
                        return
                    }
                    if let dir = tools.map({ URL(fileURLWithPath: $0) }), report["tools"] == nil, let proj = project {
                        report["tools"] = [:]
                        var t: [String: Any] = ["label": words.stringValue, "words": counts.words, "chars": counts.chars,
                                                "font": Fonts.main(of: proj.buffers[proj.main]?.text ?? "") ?? ""]
                        let c = Self.counts(ofLatex: "Some \\emph{chosen} words and $x^2$ here. % not these\n")
                        t["sourceCounts"] = [c.words, c.chars]
                        t["officeHasAptos"] = Fonts.office()["Aptos"] != nil
                        t["installedAptos"] = (try? Fonts.install("Aptos")) ?? -1
                        // ⌘A in the source: the whole page selected on the right
                        window.makeFirstResponder(source.text)
                        source.text.selectAll(nil)
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [self] in
                            page.call("getSelection().toString().includes('A Short Note')") { v in t["sourceSelectAllOnPage"] = v ?? NSNull() }
                            window.makeFirstResponder(page.web)
                            // a selection on the page selects its LaTeX in the source: a word's paragraph, then all of it for ⌘A
                            page.call("(() => { const w = document.createTreeWalker(document.getElementById('page'), NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { const i = n.data.indexOf('independent draws'); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 17); getSelection().removeAllRanges(); getSelection().addRange(r); return 1; } } })()") { [self] _ in
                                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
                                    let sel = (source.string as NSString).substring(with: source.text.selectedRange())
                                    t["sourceFromPageWord"] = sel.hasPrefix("Let $X_1") && sel.hasSuffix("\\eqref{eq:var}.")
                                    page.call("DN.selectAll()") { [self] _ in
                                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
                                            t["sourceFromPageAll"] = source.text.selectedRange().length == (source.string as NSString).length
                                        }
                                    }
                                }
                            }
                            runTypeset { [self] _, _ in
                                t["messages"] = bottom.notes.map(\.message)
                                _ = try? VersionStore(root: proj.root).create(name: "After", author: "Test", main: proj.main, files: snapshot(proj))
                                showVersionHistory(nil)
                                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [self] in
                                    guard let h = history else { report["tools"] = ["error": "no history window"]; finish(); return }
                                    h.select([1, 2])
                                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                                        let pdf = dir.appendingPathComponent("redline.pdf"), docx = dir.appendingPathComponent("redline.docx")
                                        h.savePagePDF(to: pdf) { ok in
                                            t["pdfPages"] = ok ? PDFDocument(url: pdf)?.pageCount ?? 0 : -1
                                            h.saveWord(to: docx) { err in
                                                let xml = (try? WordFile.parts(of: docx))?["word/document.xml"] ?? ""
                                                t["docx"] = ["error": err ?? "", "ins": xml.components(separatedBy: "<w:ins ").count - 1, "del": xml.components(separatedBy: "<w:del ").count - 1]
                                                h.latexdiff(typeset: false) { tex in
                                                    let text = tex.flatMap { Project.read($0) } ?? ""
                                                    t["latexdiff"] = ["DIFadd": text.components(separatedBy: "\\DIFadd{").count - 1, "DIFdel": text.components(separatedBy: "\\DIFdel{").count - 1]
                                                    report["tools"] = t
                                                    finish()
                                                }
                                            }
                                        }
                                    }
                                }
                            }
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
