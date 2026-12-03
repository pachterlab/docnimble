import AppKit
import WebKit

/// A named version of a document: the text of its files (.tex, .bib) when it was named.
struct Version {
    let id: String
    var name: String
    let date: Date
    let author: String
    let main: String
    /// A git commit (its sha): read from the repository, not renamed or deleted here.
    var commit: String? = nil
}

/// The named versions of a project, kept in its folder: .docnimble/versions/<id>/version.json and files/.
final class VersionStore {
    let dir: URL
    let root: URL
    init(root: URL) { self.root = root; dir = root.appendingPathComponent(".docnimble/versions", isDirectory: true) }

    /// Newest first: the named versions, and the git commits that changed the project.
    func list(main: String = "main.tex") -> [Version] {
        let ids = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        var all = ids.compactMap(read)
        if Git.executable != nil, FileManager.default.fileExists(atPath: root.path), Git.isRepo(root) {
            all += Git.log(root).map { sha, author, date, subject in
                Version(id: "git:" + sha, name: subject, date: date, author: author, main: main, commit: sha)
            }
        }
        return all.sorted { $0.date > $1.date }
    }

    private func read(_ id: String) -> Version? {
        let u = dir.appendingPathComponent(id).appendingPathComponent("version.json")
        guard let d = try? Data(contentsOf: u), let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
              let name = j["name"] as? String, let t = j["date"] as? Double else { return nil }
        return Version(id: id, name: name, date: Date(timeIntervalSince1970: t), author: j["author"] as? String ?? "",
                       main: j["main"] as? String ?? "main.tex")
    }

    private func write(_ v: Version) throws {
        let j: [String: Any] = ["name": v.name, "date": v.date.timeIntervalSince1970, "author": v.author, "main": v.main]
        try JSONSerialization.data(withJSONObject: j, options: [.prettyPrinted, .sortedKeys])
            .write(to: dir.appendingPathComponent(v.id).appendingPathComponent("version.json"))
    }

    /// A version's files: {path: text}.
    func files(_ v: Version) -> [String: String] {
        if let sha = v.commit { return Git.files(root, at: sha) }
        let base = dir.appendingPathComponent(v.id).appendingPathComponent("files")
        var out: [String: String] = [:]
        if let e = FileManager.default.enumerator(at: base, includingPropertiesForKeys: [.isDirectoryKey]) {
            for case let u as URL in e where (try? u.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) != true {
                if let t = Project.read(u) { out[Project.relative(u, to: base)] = t }
            }
        }
        return out
    }

    @discardableResult func create(name: String, author: String, main: String, files: [String: String]) throws -> Version {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyyMMdd-HHmmss-SSS"
        let now = Date()
        let v = Version(id: f.string(from: now), name: name, date: now, author: author, main: main)
        let base = dir.appendingPathComponent(v.id).appendingPathComponent("files")
        for (p, t) in files {
            let u = base.appendingPathComponent(p)
            try FileManager.default.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
            try t.write(to: u, atomically: true, encoding: .utf8)
        }
        try FileManager.default.createDirectory(at: dir.appendingPathComponent(v.id), withIntermediateDirectories: true)
        try write(v)
        return v
    }

    func rename(_ v: Version, to name: String) throws { var w = v; w.name = name; try write(w) }
    func delete(_ v: Version) throws { try FileManager.default.trashItem(at: dir.appendingPathComponent(v.id), resultingItemURL: nil) }
}

/// The version history window: the named versions and the document as it is now. One chosen shows it as it read
/// then; two chosen (⌘-click) show a redline of what changed from the older to the newer (redline.html).
final class VersionHistory: NSObject, NSWindowDelegate, NSTableViewDataSource, NSTableViewDelegate, NSMenuDelegate, WKScriptMessageHandler {
    let window: NSWindow
    let store: VersionStore
    private let root: URL
    private let table = NSTableView()
    private let web: WKWebView
    private let header = PaneHeader("")
    private let prev = NSButton(), next = NSButton()
    private let restoreButton = NSButton(title: "Restore This Version", target: nil, action: nil)
    private let exportButton = NSButton(title: "Export Redline", target: nil, action: nil)
    private let spinner = NSProgressIndicator()
    private(set) var versions: [Version] = []
    private var ready = false
    private var queued: [() -> Void] = []
    private var redlining: Process?

    /// The document now: its main file, its files ({path: text}), and whether it has unsaved edits.
    var current: () -> (main: String, files: [String: String], edited: Bool) = { ("main.tex", [:], false) }
    var onRestore: ((Version) -> Void)?
    var onNameVersion: (() -> Void)?
    var onClose: (() -> Void)?
    /// The last redline: {changes, added, deleted} (for the tests).
    private(set) var lastResult: [String: Any]?

    init(store: VersionStore, root: URL, title: String) {
        self.store = store
        self.root = root
        let config = WKWebViewConfiguration()
        let controller = WKUserContentController()
        config.userContentController = controller
        web = WKWebView(frame: .zero, configuration: config)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 820),
                          styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
        super.init()
        controller.add(WeakMessages(self), name: "rl")
        window.title = "Version History — " + title
        window.minSize = NSSize(width: 760, height: 460)
        window.isReleasedWhenClosed = false
        window.delegate = self
        web.setValue(false, forKey: "drawsBackground")
        if #available(macOS 13.3, *) { web.isInspectable = true }

        let col = NSTableColumn(identifier: .init("v"))
        table.addTableColumn(col)
        table.headerView = nil
        table.rowHeight = 40
        table.style = .sourceList
        table.allowsMultipleSelection = true
        table.dataSource = self; table.delegate = self
        let menu = NSMenu()
        menu.delegate = self
        table.menu = menu
        let scroll = NSScrollView()
        scroll.documentView = table
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        let name = NSButton(title: "Name Current Version…", target: self, action: #selector(nameVersion))
        name.bezelStyle = .rounded; name.controlSize = .small
        let hint = NSTextField(wrappingLabelWithString: "Choose a version to read it. ⌘-click a second to see what changed.")
        hint.font = Theme.font(11); hint.textColor = .secondaryLabelColor
        let list = NSView()
        for v in [scroll, hint, name] { v.translatesAutoresizingMaskIntoConstraints = false; list.addSubview(v) }
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: list.topAnchor), scroll.leadingAnchor.constraint(equalTo: list.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: list.trailingAnchor),
            hint.topAnchor.constraint(equalTo: scroll.bottomAnchor, constant: 8),
            hint.leadingAnchor.constraint(equalTo: list.leadingAnchor, constant: 12), hint.trailingAnchor.constraint(equalTo: list.trailingAnchor, constant: -12),
            name.topAnchor.constraint(equalTo: hint.bottomAnchor, constant: 8), name.leadingAnchor.constraint(equalTo: list.leadingAnchor, constant: 10),
            name.bottomAnchor.constraint(equalTo: list.bottomAnchor, constant: -10),
            list.widthAnchor.constraint(greaterThanOrEqualToConstant: 220),
        ])

        for (b, symbol, tip, sel) in [(prev, "chevron.up", "Previous change", #selector(previousChange)), (next, "chevron.down", "Next change", #selector(nextChange))] {
            b.image = NSImage(systemSymbolName: symbol, accessibilityDescription: tip)
            b.isBordered = false; b.toolTip = tip; b.target = self; b.action = sel
            b.symbolConfiguration = .init(pointSize: 11, weight: .semibold)
            b.contentTintColor = Theme.ink(0.65)
        }
        for b in [restoreButton, exportButton] { b.bezelStyle = .inline; b.controlSize = .small; b.font = Theme.font(11, .medium); b.target = self }
        restoreButton.action = #selector(restore)
        restoreButton.toolTip = "Go back to this version (the document as it is now is kept as a version first)"
        exportButton.action = #selector(exportMenu(_:))
        exportButton.image = NSImage(systemSymbolName: "chevron.down", accessibilityDescription: nil)
        exportButton.imagePosition = .imageTrailing
        exportButton.symbolConfiguration = .init(pointSize: 8, weight: .semibold)
        exportButton.toolTip = "Save this redline: as a PDF, as a Word document with tracked changes, or typeset with latexdiff"
        spinner.style = .spinning; spinner.controlSize = .small; spinner.isDisplayedWhenStopped = false
        for v in [prev, next, spinner, exportButton, restoreButton] { header.items.addArrangedSubview(v) }

        let right = NSView()
        for v in [header, web] { v.translatesAutoresizingMaskIntoConstraints = false; right.addSubview(v) }
        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: right.topAnchor), header.leadingAnchor.constraint(equalTo: right.leadingAnchor),
            header.trailingAnchor.constraint(equalTo: right.trailingAnchor),
            web.topAnchor.constraint(equalTo: header.bottomAnchor), web.leadingAnchor.constraint(equalTo: right.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: right.trailingAnchor), web.bottomAnchor.constraint(equalTo: right.bottomAnchor),
        ])
        let split = NSSplitView()
        split.isVertical = true
        split.dividerStyle = .thin
        split.addArrangedSubview(list); split.addArrangedSubview(right)
        split.setHoldingPriority(.defaultLow + 1, forSubviewAt: 0)
        window.contentView = split
        window.setFrameAutosaveName("DocnimbleVersions")
        if !window.setFrameUsingName("DocnimbleVersions") { window.center() }
        DispatchQueue.main.async { split.setPosition(250, ofDividerAt: 0) }

        if let dir = Bundle.main.resourceURL?.appendingPathComponent("web") {
            web.loadFileURL(dir.appendingPathComponent("redline.html"), allowingReadAccessTo: URL(fileURLWithPath: "/"))
        }
        reload()
    }

    func show() { window.makeKeyAndOrderFront(nil) }

    /// Run JavaScript in the history's page (for the tests).
    func evaluate(_ js: String, _ done: @escaping (Any?) -> Void) {
        whenReady { [self] in web.evaluateJavaScript(js) { r, _ in done(r) } }
    }

    /// List the versions again, keeping what is chosen (by id) where it can.
    func reload(select ids: [String]? = nil) {
        let keep = ids ?? table.selectedRowIndexes.map { $0 == 0 ? "" : versions[$0 - 1].id }
        versions = store.list(main: current().main)
        table.reloadData()
        var rows = IndexSet()
        for id in keep { if id.isEmpty { rows.insert(0) } else if let i = versions.firstIndex(where: { $0.id == id }) { rows.insert(i + 1) } }
        if rows.isEmpty { rows.insert(0) }
        table.selectRowIndexes(rows, byExtendingSelection: false)
        refresh()
    }

    /// Choose rows (0 is the document now; n is versions[n - 1]) and show them.
    func select(_ rows: [Int]) {
        table.selectRowIndexes(IndexSet(rows), byExtendingSelection: false)
        refresh()
    }

    // MARK: the list

    func numberOfRows(in t: NSTableView) -> Int { versions.count + 1 }

    func tableView(_ t: NSTableView, viewFor col: NSTableColumn?, row: Int) -> NSView? {
        let cell = (t.makeView(withIdentifier: VersionCell.id, owner: nil) as? VersionCell) ?? VersionCell()
        if row == 0 {
            cell.name.stringValue = "Current version"
            cell.detail.stringValue = current().edited ? "Now, with unsaved edits" : "Now"
        } else {
            let v = versions[row - 1]
            cell.name.stringValue = v.name
            cell.detail.stringValue = (v.commit.map { "⎇ " + $0.prefix(7) + " · " } ?? "") + Self.when(v.date) + (v.author.isEmpty ? "" : " · " + v.author)
        }
        return cell
    }

    func tableViewSelectionDidChange(_ n: Notification) { refresh() }

    static func when(_ d: Date) -> String {
        let f = DateFormatter()
        f.doesRelativeDateFormatting = true
        f.dateStyle = .medium; f.timeStyle = .short
        return f.string(from: d)
    }

    private func label(_ row: Int) -> String { row == 0 ? "the current version" : "“" + versions[row - 1].name + "”" }

    /// A row as the page takes it: {tex, path, files, bibs}.
    private func doc(_ row: Int) -> [String: Any] {
        let main: String, files: [String: String]
        if row == 0 { let c = current(); main = c.main; files = c.files }
        else { let v = versions[row - 1]; main = v.main; files = store.files(v) }
        return ["tex": files[main] ?? "", "path": main,
                "files": files.filter { $0.key.hasSuffix(".tex") && $0.key != main },
                "bibs": files.filter { $0.key.hasSuffix(".bib") }]
    }

    private var base: String { root.absoluteString.hasSuffix("/") ? root.absoluteString : root.absoluteString + "/" }

    private func refresh() {
        let rows = table.selectedRowIndexes.sorted()
        restoreButton.isHidden = !(rows.count == 1 && rows[0] > 0)
        exportButton.isHidden = rows.count != 2
        prev.isHidden = rows.count != 2; next.isHidden = rows.count != 2
        whenReady { [self] in
            switch rows.count {
            case 1:
                header.title.stringValue = rows[0] == 0 ? "The current version" : versions[rows[0] - 1].name + " — " + Self.when(versions[rows[0] - 1].date)
                web.callAsyncJavaScript("RL.show(v, base)", arguments: ["v": doc(rows[0]), "base": base], in: nil, in: .page) { r in
                    if case .failure(let e) = r { NSLog("version: \(e)") }
                }
            case 2:
                // newest first in the list: the lower row is the older
                let older = rows[1], newer = rows[0]
                header.title.stringValue = "Changes from \(label(older)) to \(label(newer))…"
                web.callAsyncJavaScript("return RL.compare(a, b, base)", arguments: ["a": doc(older), "b": doc(newer), "base": base], in: nil, in: .page) { [self] r in
                    switch r {
                    case .success(let v):
                        let d = v as? [String: Any] ?? [:]
                        lastResult = d
                        let n = (d["changes"] as? NSNumber)?.intValue ?? 0
                        let added = (d["added"] as? NSNumber)?.intValue ?? 0, deleted = (d["deleted"] as? NSNumber)?.intValue ?? 0
                        let what = n == 0 ? "no changes" : "\(n) change\(n == 1 ? "" : "s"): \(added) word\(added == 1 ? "" : "s") added, \(deleted) taken out"
                        header.title.stringValue = "From \(label(older)) to \(label(newer)) — \(what)"
                        prev.isEnabled = n > 0; next.isEnabled = n > 0
                    case .failure(let e): NSLog("redline: \(e)"); header.title.stringValue = "Couldn't compare these versions."
                    }
                }
            default:
                header.title.stringValue = rows.isEmpty ? "" : "Choose one version, or two to compare."
                web.evaluateJavaScript("RL.message(\(PageView.js(rows.isEmpty ? "Choose a version to read it, or two (⌘-click) to see what changed between them." : "Choose two versions to compare, not \(rows.count).")))")
            }
        }
    }

    // MARK: actions

    @objc private func nextChange() { web.evaluateJavaScript("RL.go(1)") }
    @objc private func previousChange() { web.evaluateJavaScript("RL.go(-1)") }
    @objc private func nameVersion() { onNameVersion?() }

    @objc private func restore() {
        let rows = table.selectedRowIndexes.sorted()
        guard rows.count == 1, rows[0] > 0 else { return }
        onRestore?(versions[rows[0] - 1])
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let row = table.clickedRow
        guard row > 0 else { return }
        let items: [(String, Selector)] = versions[row - 1].commit != nil ? [("Restore This Version", #selector(restoreClicked(_:)))]
            : [("Rename…", #selector(rename(_:))), ("Restore This Version", #selector(restoreClicked(_:))), ("Delete…", #selector(delete(_:)))]
        for (title, sel) in items {
            let i = NSMenuItem(title: title, action: sel, keyEquivalent: "")
            i.target = self; i.tag = row
            menu.addItem(i)
        }
    }

    @objc private func restoreClicked(_ item: NSMenuItem) { onRestore?(versions[item.tag - 1]) }

    @objc private func rename(_ item: NSMenuItem) {
        let v = versions[item.tag - 1]
        let a = NSAlert()
        a.messageText = "Rename the version"
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 22))
        field.stringValue = v.name
        a.accessoryView = field
        a.addButton(withTitle: "Rename"); a.addButton(withTitle: "Cancel")
        a.window.initialFirstResponder = field
        a.beginSheetModal(for: window) { [self] r in
            let name = field.stringValue.trimmingCharacters(in: .whitespaces)
            guard r == .alertFirstButtonReturn, !name.isEmpty else { return }
            try? store.rename(v, to: name)
            reload()
        }
    }

    @objc private func delete(_ item: NSMenuItem) {
        let v = versions[item.tag - 1]
        let a = NSAlert()
        a.messageText = "Delete the version “\(v.name)”?"
        a.informativeText = "Its copy of the document goes to the Trash. The document itself doesn't change."
        a.addButton(withTitle: "Delete"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window) { [self] r in
            guard r == .alertFirstButtonReturn else { return }
            try? store.delete(v)
            reload()
        }
    }

    // MARK: exporting the redline

    @objc private func exportMenu(_ sender: NSButton) {
        let menu = NSMenu()
        for (title, sel) in [("PDF of This Redline…", #selector(exportPagePDF)), ("Word Document with Tracked Changes…", #selector(exportWord)),
                             ("Typeset PDF (latexdiff)…", #selector(exportLatexdiffPDF)), ("LaTeX Source (latexdiff)…", #selector(exportLatexdiffTeX))] {
            let i = NSMenuItem(title: title, action: sel, keyEquivalent: "")
            i.target = self
            menu.addItem(i)
        }
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: sender.bounds.maxY + 4), in: sender)
    }

    /// The two rows compared: the older and the newer.
    private var pair: (older: Int, newer: Int)? {
        let rows = table.selectedRowIndexes.sorted()
        return rows.count == 2 ? (rows[1], rows[0]) : nil
    }

    /// Ask where to save the redline (`ext`), then `save` it there.
    private func choose(_ ext: String, _ message: String, _ save: @escaping (URL) -> Void) {
        guard let p = pair else { return }
        let main = (doc(p.newer)["path"] as? String ?? "main.tex") as NSString
        let slug = { (row: Int) in row == 0 ? "current" : self.versions[row - 1].name.replacingOccurrences(of: #"[^A-Za-z0-9]+"#, with: "-", options: .regularExpression).trimmingCharacters(in: CharacterSet(charactersIn: "-")) }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.init(filenameExtension: ext) ?? .data]
        panel.nameFieldStringValue = (main.lastPathComponent as NSString).deletingPathExtension + "-redline-" + slug(p.older) + "-to-" + slug(p.newer) + "." + ext
        panel.directoryURL = root
        panel.message = message
        panel.beginSheetModal(for: window) { r in if r == .OK, let u = panel.url { save(u) } }
    }

    /// The redline as it shows here, paginated.
    @objc private func exportPagePDF() {
        choose("pdf", "The redline as it shows here: added text in red and underlined, taken-out text struck through.") { [self] url in
            savePagePDF(to: url) { ok in
                if ok { NSWorkspace.shared.activateFileViewerSelecting([url]) } else { self.alert("Couldn't save the redline", "The PDF couldn't be made.") }
            }
        }
    }

    private var printed: ((Bool) -> Void)?

    func savePagePDF(to url: URL, done: @escaping (Bool) -> Void) {
        printed = done
        let info = NSPrintInfo.shared.copy() as! NSPrintInfo
        info.jobDisposition = .save
        info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = url
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        info.isVerticallyCentered = false
        for m in [\NSPrintInfo.topMargin, \NSPrintInfo.bottomMargin, \NSPrintInfo.leftMargin, \NSPrintInfo.rightMargin] { info[keyPath: m] = 40 }
        let op = web.printOperation(with: info)
        op.showsPrintPanel = false
        op.showsProgressPanel = false
        // WebKit prints nothing unless its view has a size
        op.view?.frame = web.bounds
        op.runModal(for: window, delegate: self, didRun: #selector(printed(_:success:context:)), contextInfo: nil)
    }

    // (called on the print operation's own thread)
    @objc private func printed(_ op: NSPrintOperation, success: Bool, context: UnsafeMutableRawPointer?) {
        DispatchQueue.main.async { [self] in
            let done = printed
            printed = nil
            done?(success)
        }
    }

    /// The redline as a Word document: the newer version with the changes from the older as tracked changes, by the
    /// newer version's author, to accept or reject in Word.
    @objc private func exportWord() {
        choose("docx", "The newer version, with what changed since the older one as Word's tracked changes.") { [self] url in
            saveWord(to: url) { [self] error in
                if let error { alert("Couldn't make the Word document", error) } else { NSWorkspace.shared.activateFileViewerSelecting([url]) }
            }
        }
    }

    /// `done` gets nil once it is written, else what went wrong.
    func saveWord(to url: URL, done: @escaping (String?) -> Void) {
        guard let p = pair else { done("Choose two versions."); return }
        let v = p.newer == 0 ? nil : versions[p.newer - 1]
        let author = v.map { $0.author.isEmpty ? $0.name : $0.author } ?? (DocumentController.me["name"] ?? "Docnimble")
        let opts: [String: Any] = ["id": String(UUID().uuidString.prefix(8)).lowercased(), "title": header.title.stringValue, "author": author,
                                   "date": ISO8601DateFormatter().string(from: v?.date ?? Date()),
                                   "font": Fonts.forWord(Fonts.main(of: doc(p.newer)["tex"] as? String ?? "")) ?? ""]
        web.callAsyncJavaScript("return RL.exportWord(opts)", arguments: ["opts": opts], in: nil, in: .page) { [self] r in
            guard case .success(let value) = r, let d = value as? [String: Any], let parts = d["parts"] as? [String: String] else {
                done("\(r)"); return
            }
            let media = d["media"] as? [[String: Any]] ?? []
            spinner.startAnimation(nil)
            DispatchQueue.global(qos: .userInitiated).async { [self] in
                let result = Result { try WordFile.write(parts: parts, media: media, root: root, to: url) }
                DispatchQueue.main.async { [self] in
                    spinner.stopAnimation(nil)
                    switch result {
                    case .success: done(nil)
                    case .failure(let e): done(e.localizedDescription)
                    }
                }
            }
        }
    }

    @objc private func exportLatexdiffPDF() {
        choose("pdf", "The redline typeset by LaTeX: latexdiff marks the changes in the document's own layout.") { [self] url in
            latexdiff(typeset: true) { [self] made in
                guard let made else { return }
                do {
                    if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
                    try FileManager.default.copyItem(at: made, to: url)
                    NSWorkspace.shared.open(url)
                } catch { alert("Couldn't save \(url.lastPathComponent)", error.localizedDescription) }
            }
        }
    }

    @objc private func exportLatexdiffTeX() {
        choose("tex", "latexdiff's marked-up LaTeX (with the \\input files brought in), which journals ask for with a revision.") { [self] url in
            latexdiff(typeset: false) { [self] made in
                guard let made else { return }
                do {
                    if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
                    try FileManager.default.copyItem(at: made, to: url)
                    NSWorkspace.shared.activateFileViewerSelecting([url])
                } catch { alert("Couldn't save \(url.lastPathComponent)", error.localizedDescription) }
            }
        }
    }

    /// The redline made by latexdiff from the two versions' files (with their \input files flattened in), in a
    /// folder of its own; typeset there (the project's pictures and styles found from its folder) when `typeset`.
    /// `done` gets the .tex, or the PDF (nil when it failed; the failure is shown).
    func latexdiff(typeset: Bool, done: @escaping (URL?) -> Void) {
        guard let p = pair, redlining == nil else { return }
        guard let latexdiff = Typesetter.find("latexdiff"), let latexmk = Typesetter.find("latexmk") else {
            alert("latexdiff wasn't found", "It comes with MacTeX and TeX Live. Install one of them, then try again.")
            return
        }
        let a = doc(p.older), b = doc(p.newer)
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("Docnimble-redline-" + UUID().uuidString)
        let main = b["path"] as? String ?? "main.tex"
        func put(_ d: [String: Any], in dir: URL) throws {
            var files = (d["files"] as? [String: String] ?? [:]).merging(d["bibs"] as? [String: String] ?? [:]) { x, _ in x }
            files[d["path"] as? String ?? "main.tex"] = d["tex"] as? String ?? ""
            for (p, t) in files {
                let u = dir.appendingPathComponent(p)
                try FileManager.default.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
                try t.write(to: u, atomically: true, encoding: .utf8)
            }
        }
        do { try put(a, in: tmp.appendingPathComponent("old")); try put(b, in: tmp.appendingPathComponent("new")) }
        catch { alert("Couldn't write the versions out", error.localizedDescription); return }
        let name = (main as NSString).deletingPathExtension.replacingOccurrences(of: "/", with: "-") + "-redline"
        let out = tmp.appendingPathComponent("new").appendingPathComponent((main as NSString).deletingLastPathComponent).appendingPathComponent(name + ".tex")
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = ["/Library/TeX/texbin", "/opt/homebrew/bin", "/usr/local/bin", env["PATH"] ?? "/usr/bin:/bin"].joined(separator: ":")
        let folder = root.appendingPathComponent((main as NSString).deletingLastPathComponent).path
        env["TEXINPUTS"] = ".:" + folder + ":" + root.path + ":"
        env["BIBINPUTS"] = ".:" + folder + ":" + root.path + ":"
        spinner.startAnimation(nil); exportButton.isEnabled = false
        let oldMain = tmp.appendingPathComponent("old").appendingPathComponent(a["path"] as? String ?? main).path
        let newMain = tmp.appendingPathComponent("new").appendingPathComponent(main).path
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            func run(_ exe: String, _ args: [String], in dir: URL, stdout: URL? = nil) -> (Int32, String) {
                let p = Process()
                p.executableURL = URL(fileURLWithPath: exe)
                p.arguments = args
                p.currentDirectoryURL = dir
                p.environment = env
                let pipe = Pipe(), errPipe = Pipe()
                p.standardOutput = pipe; p.standardError = errPipe; p.standardInput = FileHandle.nullDevice
                var data = Data(), errData = Data()
                let group = DispatchGroup()
                group.enter(); DispatchQueue.global().async { data = pipe.fileHandleForReading.readDataToEndOfFile(); group.leave() }
                group.enter(); DispatchQueue.global().async { errData = errPipe.fileHandleForReading.readDataToEndOfFile(); group.leave() }
                do { try p.run() } catch { return (-1, error.localizedDescription) }
                DispatchQueue.main.sync { redlining = p }
                p.waitUntilExit()
                group.wait()
                if let stdout { try? data.write(to: stdout) }
                return (p.terminationStatus, String(decoding: stdout == nil ? data + errData : errData, as: UTF8.self))
            }
            var (status, log) = run(latexdiff, ["--flatten", oldMain, newMain], in: tmp, stdout: out)
            var made: URL?
            if status == 0, var tex = Project.read(out) {
                // the added text in red, underlined; the deleted in red, struck through
                tex = tex.replacingOccurrences(of: "\\color{blue}\\uwave{#1}", with: "\\color{red}\\uline{#1}")
                try? tex.write(to: out, atomically: true, encoding: .utf8)
                if typeset {
                    let engine = tex.range(of: #"\\usepackage(\[[^\]]*\])?\{[^}]*(fontspec|unicode-math)"#, options: .regularExpression) != nil ? "-lualatex" : "-pdf"
                    (status, log) = run(latexmk, [engine, "-interaction=nonstopmode", out.lastPathComponent], in: out.deletingLastPathComponent())
                    let pdf = out.deletingPathExtension().appendingPathExtension("pdf")
                    if FileManager.default.fileExists(atPath: pdf.path) { made = pdf }
                } else { made = out }
            }
            DispatchQueue.main.async { [self] in
                redlining = nil
                spinner.stopAnimation(nil); exportButton.isEnabled = true
                if made == nil { alert(typeset ? "Couldn't typeset the redline" : "latexdiff couldn't compare these versions", log.split(separator: "\n").suffix(12).joined(separator: "\n")) }
                done(made)
            }
        }
    }

    private func alert(_ title: String, _ text: String) {
        let a = NSAlert()
        a.messageText = title; a.informativeText = text
        a.addButton(withTitle: "OK")
        a.beginSheetModal(for: window)
    }

    // MARK: the page

    private func whenReady(_ f: @escaping () -> Void) { if ready { f() } else { queued.append(f) } }

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard (m.body as? [String: Any])?["type"] as? String == "ready" else { return }
        ready = true
        let q = queued; queued = []
        q.forEach { $0() }
    }

    func windowWillClose(_ n: Notification) {
        redlining?.terminate()
        onClose?()
    }
}

private final class VersionCell: NSTableCellView {
    static let id = NSUserInterfaceItemIdentifier("version")
    let name = NSTextField(labelWithString: "")
    let detail = NSTextField(labelWithString: "")

    init() {
        super.init(frame: .zero)
        identifier = Self.id
        name.font = Theme.font(12.5, .medium)
        detail.font = Theme.font(11); detail.textColor = .secondaryLabelColor
        for l in [name, detail] { l.lineBreakMode = .byTruncatingTail; l.translatesAutoresizingMaskIntoConstraints = false; addSubview(l) }
        NSLayoutConstraint.activate([
            name.topAnchor.constraint(equalTo: topAnchor, constant: 4), name.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 6),
            name.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -6),
            detail.topAnchor.constraint(equalTo: name.bottomAnchor, constant: 1), detail.leadingAnchor.constraint(equalTo: name.leadingAnchor),
            detail.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -6),
        ])
    }
    required init?(coder: NSCoder) { fatalError() }
}

/// The message handler, held weakly: WKUserContentController keeps its handlers.
private final class WeakMessages: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ t: WKScriptMessageHandler) { target = t }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { target?.userContentController(c, didReceive: m) }
}
