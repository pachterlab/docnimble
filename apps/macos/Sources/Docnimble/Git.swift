import AppKit

/// git, for a project in a repository (on GitHub, or Overleaf's git): the files changed, commit, pull and push.
/// Commits also show in the version history, to read or compare like named versions.
enum Git {
    struct Result { let status: Int32; let out: String; let err: String; var ok: Bool { status == 0 } }

    static var executable: String? {
        ["/usr/bin/git", "/opt/homebrew/bin/git", "/usr/local/bin/git"].first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    /// Run git in a folder. It never asks for a password here (that would hang): an error says to sign in once in
    /// the terminal instead.
    @discardableResult static func run(_ args: [String], in dir: URL) -> Result {
        guard let git = executable else { return Result(status: -1, out: "", err: "git wasn't found. Install the Xcode Command Line Tools (xcode-select --install).") }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: git)
        p.arguments = args
        p.currentDirectoryURL = dir
        var env = ProcessInfo.processInfo.environment
        env["GIT_TERMINAL_PROMPT"] = "0"
        env["GIT_ASKPASS"] = "/usr/bin/true"
        env["PATH"] = ["/opt/homebrew/bin", "/usr/local/bin", env["PATH"] ?? "/usr/bin:/bin"].joined(separator: ":")
        p.environment = env
        let out = Pipe(), err = Pipe()
        p.standardOutput = out; p.standardError = err; p.standardInput = FileHandle.nullDevice
        var o = Data(), e = Data()
        let group = DispatchGroup()
        group.enter(); DispatchQueue.global().async { o = out.fileHandleForReading.readDataToEndOfFile(); group.leave() }
        group.enter(); DispatchQueue.global().async { e = err.fileHandleForReading.readDataToEndOfFile(); group.leave() }
        do { try p.run() } catch { return Result(status: -1, out: "", err: error.localizedDescription) }
        p.waitUntilExit()
        group.wait()
        return Result(status: p.terminationStatus, out: String(decoding: o, as: UTF8.self), err: String(decoding: e, as: UTF8.self))
    }

    /// Whether the folder is in a repository.
    static func isRepo(_ dir: URL) -> Bool { run(["rev-parse", "--is-inside-work-tree"], in: dir).out.hasPrefix("true") }

    /// The commits that changed the folder, newest first: (sha, author, date, subject).
    static func log(_ dir: URL, limit: Int = 40) -> [(String, String, Date, String)] {
        let r = run(["log", "-n", String(limit), "--format=%H%x1f%an%x1f%at%x1f%s", "--", "."], in: dir)
        guard r.ok else { return [] }
        return r.out.split(separator: "\n").compactMap { line in
            let f = line.split(separator: "\u{1f}", omittingEmptySubsequences: false).map(String.init)
            guard f.count >= 4, let t = Double(f[2]) else { return nil }
            return (f[0], f[1], Date(timeIntervalSince1970: t), f[3])
        }
    }

    /// The .tex and .bib files of the folder as they were in a commit: {path in the folder: text}.
    static func files(_ dir: URL, at sha: String) -> [String: String] {
        let prefix = run(["rev-parse", "--show-prefix"], in: dir).out.trimmingCharacters(in: .whitespacesAndNewlines)
        let list = run(["ls-tree", "-r", "--name-only", sha, "--", "."], in: dir)
        var out: [String: String] = [:]
        for path in list.out.split(separator: "\n").map(String.init) where path.hasSuffix(".tex") || path.hasSuffix(".bib") {
            let r = run(["show", sha + ":" + path], in: dir)
            if r.ok { out[path.hasPrefix(prefix) ? String(path.dropFirst(prefix.count)) : path] = r.out }
        }
        return out
    }

    static let ignore = """
    # LaTeX's build files (Docnimble)
    *.aux
    *.log
    *.fls
    *.fdb_latexmk
    *.synctex.gz
    *.out
    *.toc
    *.lof
    *.lot
    *.bbl
    *.blg
    *.bcf
    *.run.xml
    *.nav
    *.snm
    *.vrb
    *.loc
    *.soc
    .DS_Store

    """
}

/// The Git tab under the panes: the branch, the files changed, a commit message, and Pull and Push.
final class GitPanel: NSView, NSTableViewDataSource, NSTableViewDelegate {
    private let table = NSTableView()
    private let branch = NSTextField(labelWithString: "")
    private let message = NSTextField()
    private let commitButton = NSButton(title: "Commit", target: nil, action: nil)
    private let pullButton = NSButton(title: "Pull", target: nil, action: nil)
    private let pushButton = NSButton(title: "Push", target: nil, action: nil)
    private let initButton = NSButton(title: "Create Repository", target: nil, action: nil)
    private let remoteButton = NSButton(title: "Add Remote…", target: nil, action: nil)
    private let note = NSTextField(wrappingLabelWithString: "")
    private let spinner = NSProgressIndicator()
    private var changes: [(String, String)] = []           // (status, path)
    private var dir: URL?
    private var busy = false
    /// Before a commit or a pull: save the document. `then(false)` stops.
    var beforeAction: ((@escaping (Bool) -> Void) -> Void)?
    /// After a pull (the files may have changed) or a commit (the history did).
    var afterPull: (() -> Void)?
    var afterCommit: (() -> Void)?
    /// The pulls running: while true, changes on disk are git's, not edits to suggest.
    private(set) var pulling = false

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        Theme.layerColors(self) { $0.layer?.backgroundColor = Theme.codeBackground.cgColor }
        table.addTableColumn(NSTableColumn(identifier: .init("f")))
        table.headerView = nil
        table.rowSizeStyle = .small
        table.backgroundColor = .clear
        table.dataSource = self; table.delegate = self
        let scroll = NSScrollView()
        scroll.documentView = table; scroll.hasVerticalScroller = true; scroll.drawsBackground = false
        branch.font = Theme.font(11.5, .semibold)
        message.placeholderString = "What changed (the commit message)"
        message.font = Theme.font(12)
        message.target = self; message.action = #selector(commit)
        for (b, sel) in [(commitButton, #selector(commit)), (pullButton, #selector(pull)), (pushButton, #selector(push)),
                         (initButton, #selector(createRepo)), (remoteButton, #selector(addRemote))] {
            b.target = self; b.action = sel; b.bezelStyle = .rounded; b.controlSize = .small
        }
        commitButton.keyEquivalent = ""
        pullButton.toolTip = "Get your collaborators' commits (git pull)"
        pushButton.toolTip = "Send your commits (git push)"
        note.font = Theme.font(11); note.textColor = .secondaryLabelColor
        spinner.style = .spinning; spinner.controlSize = .small; spinner.isDisplayedWhenStopped = false
        let top = NSStackView(views: [branch, spinner, NSView(), initButton, remoteButton, pullButton, pushButton])
        top.spacing = 8
        let bottom = NSStackView(views: [message, commitButton])
        bottom.spacing = 8
        for v in [top, scroll, note, bottom] { v.translatesAutoresizingMaskIntoConstraints = false; addSubview(v) }
        NSLayoutConstraint.activate([
            top.topAnchor.constraint(equalTo: topAnchor, constant: 6), top.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            top.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10),
            scroll.topAnchor.constraint(equalTo: top.bottomAnchor, constant: 4), scroll.leadingAnchor.constraint(equalTo: leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: trailingAnchor),
            note.topAnchor.constraint(equalTo: scroll.bottomAnchor, constant: 4), note.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            note.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10),
            bottom.topAnchor.constraint(equalTo: note.bottomAnchor, constant: 4), bottom.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            bottom.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10), bottom.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -8),
            message.widthAnchor.constraint(greaterThanOrEqualToConstant: 200),
        ])
    }
    required init?(coder: NSCoder) { fatalError() }

    func set(folder: URL?) { dir = folder; refresh() }

    /// Read the repository's state again (in the background).
    func refresh() {
        guard let dir else { return }
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            let repo = Git.isRepo(dir)
            var head = "", list: [(String, String)] = [], remote = false, ahead = ""
            if repo {
                head = Git.run(["rev-parse", "--abbrev-ref", "HEAD"], in: dir).out.trimmingCharacters(in: .whitespacesAndNewlines)
                list = Git.run(["status", "--porcelain", "--", "."], in: dir).out.split(separator: "\n").map { l in
                    let s = String(l)
                    return (String(s.prefix(2)).trimmingCharacters(in: .whitespaces), String(s.dropFirst(3)))
                }
                remote = !Git.run(["remote"], in: dir).out.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                let counts = Git.run(["rev-list", "--left-right", "--count", "@{upstream}...HEAD"], in: dir)
                if counts.ok {
                    let n = counts.out.split(whereSeparator: { $0 == "\t" || $0 == " " || $0 == "\n" }).compactMap { Int($0) }
                    if n.count == 2 { ahead = [n[0] > 0 ? "\(n[0]) to pull" : nil, n[1] > 0 ? "\(n[1]) to push" : nil].compactMap { $0 }.joined(separator: ", ") }
                }
            }
            DispatchQueue.main.async { [self] in
                changes = list
                table.reloadData()
                initButton.isHidden = repo
                remoteButton.isHidden = !repo || remote
                pullButton.isHidden = !repo || !remote; pushButton.isHidden = !repo || !remote
                message.isEnabled = repo; commitButton.isEnabled = repo && !list.isEmpty
                branch.stringValue = repo ? "⎇ " + head + (ahead.isEmpty ? "" : "  ·  " + ahead) : "Not in a git repository"
                if !busy {
                    note.stringValue = !repo ? "Keep the document's history with git, and share it through GitHub or Overleaf (Overleaf ▸ Menu ▸ Git gives the address)."
                        : list.isEmpty ? "No changes since the last commit." : "\(list.count) file\(list.count == 1 ? "" : "s") changed since the last commit."
                }
            }
        }
    }

    func numberOfRows(in t: NSTableView) -> Int { changes.count }

    func tableView(_ t: NSTableView, viewFor col: NSTableColumn?, row: Int) -> NSView? {
        let (s, path) = changes[row]
        let label = ["M": "modified", "A": "added", "D": "deleted", "R": "renamed", "??": "new", "U": "conflict", "UU": "conflict"][s] ?? s
        let v = NSTableCellView()
        let a = NSTextField(labelWithString: path); a.font = Theme.mono(11); a.lineBreakMode = .byTruncatingMiddle
        let b = NSTextField(labelWithString: label); b.font = Theme.font(11)
        b.textColor = label == "conflict" ? .systemRed : label == "new" || label == "added" ? .systemGreen : .secondaryLabelColor
        for x in [a, b] { x.translatesAutoresizingMaskIntoConstraints = false; v.addSubview(x) }
        NSLayoutConstraint.activate([
            a.leadingAnchor.constraint(equalTo: v.leadingAnchor, constant: 10), a.centerYAnchor.constraint(equalTo: v.centerYAnchor),
            b.leadingAnchor.constraint(greaterThanOrEqualTo: a.trailingAnchor, constant: 8),
            b.trailingAnchor.constraint(equalTo: v.trailingAnchor, constant: -10), b.centerYAnchor.constraint(equalTo: v.centerYAnchor),
        ])
        return v
    }

    private func work(_ title: String, _ steps: @escaping (URL) -> Git.Result, done: ((Git.Result) -> Void)? = nil) {
        guard let dir, !busy else { return }
        busy = true
        spinner.startAnimation(nil)
        note.stringValue = title + "…"
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            let r = steps(dir)
            DispatchQueue.main.async { [self] in
                busy = false
                spinner.stopAnimation(nil)
                note.stringValue = r.ok ? title + ": done." : Self.explain(r.err.isEmpty ? r.out : r.err)
                done?(r)
                refresh()
            }
        }
    }

    /// git's error, said plainly where it is a common one.
    static func explain(_ err: String) -> String {
        let e = err.trimmingCharacters(in: .whitespacesAndNewlines)
        if e.contains("terminal prompts disabled") || e.contains("Authentication failed") || e.contains("could not read Username") {
            return "git needs you to sign in. Run `git pull` once in the terminal below (an Overleaf or GitHub token as the password), then try again."
        }
        if e.contains("CONFLICT") || e.contains("Merge conflict") { return "Your edits and theirs changed the same lines. The files now show both (<<<<<<<); fix them, then commit." }
        if e.contains("rejected") && e.contains("fetch first") { return "Your collaborators pushed first. Pull, then push again." }
        if e.contains("Please tell me who you are") { return "git doesn't know your name yet: run git config --global user.name \"Your Name\" and user.email in the terminal." }
        return e.split(separator: "\n").suffix(3).joined(separator: " ")
    }

    @objc private func commit() {
        let text = message.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { note.stringValue = "Say what changed first (the commit message)."; window?.makeFirstResponder(message); return }
        let go = { [self] in
            work("Commit", { dir in
                let add = Git.run(["add", "-A", "--", "."], in: dir)
                return add.ok ? Git.run(["commit", "-m", text], in: dir) : add
            }, done: { [self] r in if r.ok { message.stringValue = ""; afterCommit?() } })
        }
        if let b = beforeAction { b { ok in if ok { go() } } } else { go() }
    }

    @objc private func pull() {
        let go = { [self] in
            pulling = true
            work("Pull", { dir in Git.run(["pull", "--no-rebase", "--no-edit"], in: dir) }, done: { [self] _ in
                // the watcher reads the files again a moment later; until then they are git's
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [self] in pulling = false }
                afterPull?()
            })
        }
        if let b = beforeAction { b { ok in if ok { go() } } } else { go() }
    }

    @objc private func push() { work("Push") { dir in Git.run(["push", "-u", "origin", "HEAD"], in: dir) } }

    @objc private func createRepo() {
        work("Create repository") { dir in
            let r = Git.run(["init"], in: dir)
            let ignore = dir.appendingPathComponent(".gitignore")
            if r.ok, !FileManager.default.fileExists(atPath: ignore.path) { try? Git.ignore.write(to: ignore, atomically: true, encoding: .utf8) }
            return r
        }
    }

    @objc private func addRemote() {
        guard let w = window else { return }
        let a = NSAlert()
        a.messageText = "Where to push the document"
        a.informativeText = "A repository's address: on GitHub (https://github.com/you/paper.git), or the git address Overleaf gives under Menu ▸ Git."
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 360, height: 22))
        field.placeholderString = "https://"
        a.accessoryView = field
        a.addButton(withTitle: "Add"); a.addButton(withTitle: "Cancel")
        a.window.initialFirstResponder = field
        a.beginSheetModal(for: w) { [self] r in
            let url = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            guard r == .alertFirstButtonReturn, !url.isEmpty else { return }
            work("Add remote") { dir in Git.run(["remote", "add", "origin", url], in: dir) }
        }
    }
}
