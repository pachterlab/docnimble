import AppKit

/// The app's settings (Docnimble ▸ Settings…, ⌘,): who you are in comments and suggestions, the AI agent the
/// terminal runs, and how edits from outside come in. Kept in UserDefaults.
enum Settings {
    static let changed = Notification.Name("DocnimbleSettingsChanged")

    /// The command the terminal's Run button types, and the agent ✦ Ask talks to ("claude", "codex", or any command).
    static var agent: String {
        get { UserDefaults.standard.string(forKey: "terminal.agent") ?? "claude" }
        set { UserDefaults.standard.set(newValue, forKey: "terminal.agent"); NotificationCenter.default.post(name: changed, object: nil) }
    }

    /// Start the agent in the terminal when a document opens.
    static var startAgent: Bool {
        get { UserDefaults.standard.bool(forKey: "terminal.startAgent") }
        set { UserDefaults.standard.set(newValue, forKey: "terminal.startAgent") }
    }
}

/// The coding agents Docnimble knows how to start and install.
struct AIAgent {
    let title, command, install: String
    static let all = [
        AIAgent(title: "Claude Code", command: "claude", install: "curl -fsSL https://claude.ai/install.sh | bash"),
        AIAgent(title: "Codex (OpenAI)", command: "codex", install: "npm install -g @openai/codex"),
        AIAgent(title: "Gemini CLI (Google)", command: "gemini", install: "npm install -g @google/gemini-cli"),
    ]
}

final class SettingsWindow: NSObject, NSWindowDelegate {
    static var shared: SettingsWindow?
    let window: NSWindow
    private let name = NSTextField()
    private let initials = NSTextField()
    private let agent = NSPopUpButton()
    private let custom = NSTextField()
    private let start = NSButton(checkboxWithTitle: "Start the agent in the terminal when a document opens", target: nil, action: nil)
    private let outside = NSButton(checkboxWithTitle: "Show outside edits (the agent's, a sync's) as suggestions", target: nil, action: nil)
    private var grid: NSGridView!

    static func show() {
        if shared == nil { shared = SettingsWindow() }
        shared?.load()
        shared?.window.makeKeyAndOrderFront(nil)
    }

    override init() {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 520, height: 300), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        super.init()
        window.title = "Settings"
        window.isReleasedWhenClosed = false
        window.delegate = self

        name.placeholderString = "Your name"
        initials.placeholderString = "Initials"
        for a in AIAgent.all { agent.addItem(withTitle: a.title); agent.lastItem?.representedObject = a.command }
        agent.menu?.addItem(.separator())
        agent.addItem(withTitle: "Custom command")
        agent.lastItem?.representedObject = ""
        agent.target = self; agent.action = #selector(agentChosen)
        custom.placeholderString = "e.g. aider, or claude --model opus"
        for f in [name, initials, custom] { f.target = self; f.action = #selector(changed) }
        for b in [start, outside] { b.target = self; b.action = #selector(changed) }

        func label(_ s: String) -> NSTextField { let l = NSTextField(labelWithString: s); l.alignment = .right; return l }
        func hint(_ s: String) -> NSTextField {
            let l = NSTextField(wrappingLabelWithString: s); l.font = Theme.font(11); l.textColor = .secondaryLabelColor
            l.preferredMaxLayoutWidth = 340
            return l
        }
        let who = NSStackView(views: [name, initials]); who.spacing = 8
        name.widthAnchor.constraint(equalToConstant: 230).isActive = true
        initials.widthAnchor.constraint(equalToConstant: 80).isActive = true
        grid = NSGridView(views: [
            [label("Your name:"), who],
            [NSGridCell.emptyContentView, hint("On your comments and tracked changes; the initials are their id (\\added[id=…]).")],
            [label("AI agent:"), agent],
            [NSGridCell.emptyContentView, custom],
            [NSGridCell.emptyContentView, hint("The terminal's Run button starts it, and ✦ Ask (⇧⌘A) sends it the passage you select.")],
            [NSGridCell.emptyContentView, start],
            [label("Edits:"), outside],
        ])
        grid.rowSpacing = 8; grid.columnSpacing = 10
        grid.column(at: 0).xPlacement = .trailing
        grid.rowAlignment = .firstBaseline
        custom.widthAnchor.constraint(equalToConstant: 318).isActive = true
        grid.translatesAutoresizingMaskIntoConstraints = false
        let content = NSView()
        content.addSubview(grid)
        NSLayoutConstraint.activate([
            grid.topAnchor.constraint(equalTo: content.topAnchor, constant: 22), grid.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -22),
            grid.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 24), grid.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -24),
        ])
        window.contentView = content
        window.setContentSize(content.fittingSize)
        // the page's toolbar toggles outside edits too
        NotificationCenter.default.addObserver(forName: Settings.changed, object: nil, queue: .main) { [weak self] _ in
            self?.outside.state = DocumentController.suggestsOutsideEdits ? .on : .off
        }
        window.center()
    }

    private func load() {
        let me = DocumentController.me
        name.stringValue = me["name"] ?? ""
        initials.stringValue = me["id"] ?? ""
        let a = Settings.agent
        if let i = agent.itemArray.firstIndex(where: { ($0.representedObject as? String) == a }) { agent.selectItem(at: i); custom.stringValue = "" }
        else { agent.selectItem(at: agent.numberOfItems - 1); custom.stringValue = a }
        showCustom(agent.selectedItem?.representedObject as? String ?? "")
        start.state = Settings.startAgent ? .on : .off
        outside.state = DocumentController.suggestsOutsideEdits ? .on : .off
    }

    @objc private func agentChosen() {
        let c = agent.selectedItem?.representedObject as? String ?? ""
        showCustom(c)
        if c.isEmpty { window.makeFirstResponder(custom) }
        changed()
    }

    /// The custom command's row, for "Custom command" (picked: "").
    private func showCustom(_ picked: String) {
        grid.row(at: 3).isHidden = !picked.isEmpty
        window.setContentSize(window.contentView?.fittingSize ?? window.frame.size)
    }

    @objc private func changed() {
        let d = UserDefaults.standard
        let n = name.stringValue.trimmingCharacters(in: .whitespaces)
        let i = initials.stringValue.replacingOccurrences(of: #"[^A-Za-z0-9]"#, with: "", options: .regularExpression)
        if !n.isEmpty { d.set(n, forKey: "authorName") }
        if !i.isEmpty { d.set(i, forKey: "authorId") }
        let picked = agent.selectedItem?.representedObject as? String ?? ""
        let c = picked.isEmpty ? custom.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) : picked
        if !c.isEmpty, c != Settings.agent { Settings.agent = c }
        Settings.startAgent = start.state == .on
        DocumentController.suggestsOutsideEdits = outside.state == .on
        NotificationCenter.default.post(name: Settings.changed, object: nil)
    }

    // the fields' last edits, when the window closes before Return
    func windowWillClose(_ n: Notification) { changed() }
}

/// The page pane of a window with no document: open one, or start one.
final class EmptyState: NSView {
    let open = NSButton(title: "Open…", target: nil, action: nil)
    let new = NSButton(title: "New Document…", target: nil, action: nil)

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        Theme.layerColors(self) { $0.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor }
        let title = NSTextField(labelWithString: "No document open")
        title.font = Theme.font(17, .semibold)
        let text = NSTextField(wrappingLabelWithString: "Open a LaTeX document (⌘O), or start a new one from a template (⌘N). You can also open a Word document to make a LaTeX one from it.")
        text.font = Theme.font(12.5); text.textColor = .secondaryLabelColor; text.alignment = .center
        text.preferredMaxLayoutWidth = 340
        for b in [open, new] { b.bezelStyle = .rounded; b.controlSize = .large }
        open.keyEquivalent = "\r"
        let buttons = NSStackView(views: [new, open]); buttons.spacing = 10
        let stack = NSStackView(views: [title, text, buttons])
        stack.orientation = .vertical; stack.spacing = 12
        stack.setCustomSpacing(18, after: text)
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([stack.centerXAnchor.constraint(equalTo: centerXAnchor), stack.centerYAnchor.constraint(equalTo: centerYAnchor, constant: -30),
                                     stack.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor, constant: -40)])
    }
    required init?(coder: NSCoder) { fatalError() }
}
