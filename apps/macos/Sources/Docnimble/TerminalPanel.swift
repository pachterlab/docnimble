import AppKit
import SwiftTerm

/// The terminal under the panes: a login shell in the document's folder, where an AI agent (Claude Code, Codex,
/// ...) edits the LaTeX. The panes reload when it changes the file.
final class TerminalPanel: NSView, LocalProcessTerminalViewDelegate {
    let header = PaneHeader("Terminal")
    private let term = LocalProcessTerminalView(frame: .zero)
    private let runButton = NSButton(title: "", target: nil, action: nil)
    private var started = false
    private var directory = NSHomeDirectory()
    private var file: String?
    private var installed: Set<String>?

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        term.processDelegate = self
        // the terminal keeps resolved RGB colours, so set them again on a light/dark switch
        Theme.layerColors(self) { s in
            s.layer?.backgroundColor = Theme.codeBackground.cgColor
            let fg = Theme.dynamic(light: NSColor(white: 0.12, alpha: 1), dark: NSColor(white: 0.9, alpha: 1))
            s.term.nativeBackgroundColor = Theme.codeBackground.usingColorSpace(.sRGB) ?? Theme.codeBackground
            s.term.nativeForegroundColor = fg.usingColorSpace(.sRGB) ?? fg
            s.term.needsDisplay = true
        }
        term.font = Theme.mono(12)
        term.caretViewTracksFocus = true

        runButton.target = self; runButton.action = #selector(runAgent)
        runButton.bezelStyle = .inline; runButton.controlSize = .small; runButton.font = Theme.font(11, .medium)
        runButton.contentTintColor = Theme.accent
        let chooser = barButton("chevron.down", "Choose the AI coding agent", self, #selector(chooseAgent(_:)))
        chooser.symbolConfiguration = .init(pointSize: 9, weight: .semibold)
        let run = NSStackView(views: [runButton, chooser]); run.spacing = 2
        updateRunButton()
        NotificationCenter.default.addObserver(forName: Settings.changed, object: nil, queue: .main) { [weak self] _ in self?.updateRunButton() }
        for v in [run, barButton("arrow.clockwise", "Restart shell", self, #selector(restart))] { header.items.addArrangedSubview(v) }

        for v in [header, term] { v.translatesAutoresizingMaskIntoConstraints = false; addSubview(v) }
        NSLayoutConstraint.activate([
            header.leadingAnchor.constraint(equalTo: leadingAnchor), header.trailingAnchor.constraint(equalTo: trailingAnchor),
            header.topAnchor.constraint(equalTo: topAnchor),
            term.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 6), term.trailingAnchor.constraint(equalTo: trailingAnchor),
            term.topAnchor.constraint(equalTo: header.bottomAnchor, constant: 4), term.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
    }
    required init?(coder: NSCoder) { fatalError() }

    /// Start the shell in the document's folder (again, when another document is opened).
    func start(in dir: String, file f: String?) {
        if started, dir == directory { file = f; return }
        directory = dir; file = f
        if started { term.terminate() }
        started = true
        var env = ProcessInfo.processInfo.environment
        env["TERM"] = "xterm-256color"; env["COLORTERM"] = "truecolor"
        if let f { env["DOCNIMBLE_FILE"] = f }
        let extra = [NSHomeDirectory() + "/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", "/Library/TeX/texbin"]
        env["PATH"] = (extra + (env["PATH"] ?? "/usr/bin:/bin").split(separator: ":").map(String.init)).joined(separator: ":")
        let shell = env["SHELL"] ?? "/bin/zsh"
        term.startProcess(executable: shell, args: ["-l"], environment: env.map { "\($0.key)=\($0.value)" },
                          execName: "-" + (shell as NSString).lastPathComponent, currentDirectory: dir)
        if installed == nil { checkInstalled() }
    }

    func terminate() { if started { term.terminate() } }
    /// Hide the shell (the Messages or Git tab is showing), keeping the header with its tabs.
    func setTerminalHidden(_ h: Bool) { term.isHidden = h; header.items.isHidden = h }
    func focus() { window?.makeFirstResponder(term) }
    /// The program in the foreground of the shell (an agent), nil while the shell waits at its prompt.
    var foregroundCommand: String? {
        guard started, let p = term.process, p.running, p.childfd >= 0 else { return nil }
        let group = tcgetpgrp(p.childfd)
        guard group > 0, group != p.shellPid else { return nil }
        var name = [CChar](repeating: 0, count: 256)
        return proc_name(group, &name, UInt32(name.count)) > 0 ? String(cString: name) : "a command"
    }

    @objc private func restart() { started = false; start(in: directory, file: file); focus() }

    /// The agent's name, for its edits shown as suggestions ("Claude").
    var agentName: String {
        let c = agent.split(separator: " ").first.map(String.init) ?? agent
        return ["claude": "Claude", "codex": "Codex", "gemini": "Gemini", "aider": "Aider"][c] ?? (c.prefix(1).uppercased() + c.dropFirst())
    }

    /// Give the agent a request: typed into it when it is running, else it is started with the request.
    func ask(_ prompt: String) {
        let line = prompt.replacingOccurrences(of: "\n", with: " ")
        if foregroundCommand != nil {
            term.send(txt: line)
            // a moment for the agent's input to take the text, then Return
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in self?.term.send(txt: "\r") }
            return
        }
        let cmd = agent, name = cmd.split(separator: " ").first.map(String.init) ?? cmd
        let quoted = "'" + line.replacingOccurrences(of: "'", with: "'\\''") + "'"
        let go = { [weak self] in
            guard let self else { return }
            if let i = self.installed, !i.contains(name) { self.offerInstall(name); return }
            // Claude Code and Codex take a first request as their argument; Gemini CLI with -i
            if ["claude", "codex"].contains(name) { self.term.send(txt: cmd + " " + quoted + "\r") }
            else if name == "gemini" { self.term.send(txt: cmd + " -i " + quoted + "\r") }
            else {
                self.term.send(txt: cmd + "\r")
                DispatchQueue.main.asyncAfter(deadline: .now() + 3) { self.term.send(txt: line + "\r") }
            }
        }
        if installed == nil { checkInstalled(then: go) } else { go() }
    }

    // MARK: the agent

    private var agent: String {
        get { Settings.agent }
        set { Settings.agent = newValue }
    }

    /// Run the agent once the shell has had a moment to start (Settings: start the agent when a document opens).
    func startAgentSoon() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
            guard let self, self.foregroundCommand == nil else { return }
            self.runAgent()
        }
    }
    private func updateRunButton() {
        let name = agent.split(separator: " ").first.map(String.init) ?? agent
        runButton.title = "Run \(name)"
        runButton.toolTip = "Type `\(agent)` into the terminal"
    }

    /// Which agents are on the PATH of an interactive login shell.
    private func checkInstalled(then done: (() -> Void)? = nil) {
        let names = Set(AIAgent.all.map(\.command) + [agent.split(separator: " ").first.map(String.init) ?? agent])
        let script = "for c in \(names.sorted().joined(separator: " ")); do command -v $c >/dev/null 2>&1 && echo \"@@$c\"; done"
        DispatchQueue.global(qos: .userInitiated).async {
            let p = Process(), out = Pipe()
            p.executableURL = URL(fileURLWithPath: ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh")
            p.arguments = ["-ilc", script]
            var env = ProcessInfo.processInfo.environment
            let extra = [NSHomeDirectory() + "/.local/bin", "/opt/homebrew/bin", "/usr/local/bin"]
            env["PATH"] = (extra + (env["PATH"] ?? "/usr/bin:/bin").split(separator: ":").map(String.init)).joined(separator: ":")
            p.environment = env
            p.standardOutput = out; p.standardError = FileHandle.nullDevice; p.standardInput = FileHandle.nullDevice
            var found: Set<String>?
            if (try? p.run()) != nil {
                DispatchQueue.global().asyncAfter(deadline: .now() + 5) { if p.isRunning { p.terminate() } }
                let data = out.fileHandleForReading.readDataToEndOfFile()
                p.waitUntilExit()
                if p.terminationReason == .exit {
                    found = Set((String(data: data, encoding: .utf8) ?? "").split(separator: "\n")
                        .filter { $0.hasPrefix("@@") }.map { String($0.dropFirst(2)) })
                }
            }
            DispatchQueue.main.async { if let f = found { self.installed = f }; done?() }
        }
    }

    @objc func runAgent() {
        let cmd = agent, name = cmd.split(separator: " ").first.map(String.init) ?? cmd
        let go = { [weak self] in
            guard let self = self else { return }
            if let i = self.installed, !i.contains(name) { self.offerInstall(name) } else { self.term.send(txt: cmd + "\r"); self.focus() }
        }
        if installed == nil || installed?.contains(name) == false { checkInstalled(then: go) } else { go() }
    }

    private func offerInstall(_ name: String) {
        let a = AIAgent.all.first { $0.command == name }
        let alert = NSAlert()
        alert.messageText = "\(a?.title ?? name) isn't installed"
        alert.informativeText = a.map { "Install it with:\n\n\($0.install)\n\nthen sign in the first time you run it." }
            ?? "`\(name)` wasn't found on your shell's PATH."
        if a != nil { alert.addButton(withTitle: "Type Install Command") }
        alert.addButton(withTitle: a != nil ? "Cancel" : "OK")
        guard let w = window else { return }
        alert.beginSheetModal(for: w) { [weak self] r in
            guard let self = self, let a = a, r == .alertFirstButtonReturn else { return }
            self.term.send(txt: a.install); self.focus()
        }
    }

    @objc private func chooseAgent(_ sender: NSButton) {
        let menu = NSMenu()
        for a in AIAgent.all {
            let title = a.title + (installed.map { $0.contains(a.command) ? "" : "  (not installed)" } ?? "")
            let item = NSMenuItem(title: title, action: #selector(pickAgent(_:)), keyEquivalent: "")
            item.target = self; item.representedObject = a.command; item.state = agent == a.command ? .on : .off
            menu.addItem(item)
        }
        menu.addItem(.separator())
        let isCustom = !AIAgent.all.contains { $0.command == agent }
        let custom = NSMenuItem(title: isCustom ? "Custom: \(agent)…" : "Custom Command…", action: #selector(customAgent), keyEquivalent: "")
        custom.target = self; custom.state = isCustom ? .on : .off
        menu.addItem(custom)
        menu.addItem(.separator())
        let settings = NSMenuItem(title: "Settings…", action: #selector(openSettings), keyEquivalent: "")
        settings.target = self
        menu.addItem(settings)
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: sender.bounds.maxY + 4), in: sender)
    }

    @objc private func pickAgent(_ item: NSMenuItem) {
        guard let c = item.representedObject as? String else { return }
        agent = c; runAgent()
    }

    @objc private func customAgent() {
        let alert = NSAlert()
        alert.messageText = "Custom agent command"
        alert.informativeText = "Typed into the terminal by the Run button, e.g. `aider` or `claude --model opus`."
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 22))
        field.stringValue = agent
        alert.accessoryView = field
        alert.addButton(withTitle: "Use"); alert.addButton(withTitle: "Cancel")
        guard let w = window else { return }
        alert.beginSheetModal(for: w) { [weak self] r in
            let c = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let self = self, r == .alertFirstButtonReturn, !c.isEmpty else { return }
            self.agent = c; self.checkInstalled()
        }
        DispatchQueue.main.async { w.attachedSheet?.makeFirstResponder(field) }
    }

    @objc private func openSettings() { SettingsWindow.show() }

    // MARK: LocalProcessTerminalViewDelegate
    func sizeChanged(source: LocalProcessTerminalView, newCols: Int, newRows: Int) {}
    func setTerminalTitle(source: LocalProcessTerminalView, title t: String) {}
    func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}
    func processTerminated(source: TerminalView, exitCode: Int32?) {
        term.feed(text: "\r\n[process finished — press ↻ to start a new shell]\r\n")
    }
}
