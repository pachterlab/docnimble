import AppKit

/// Under the panes: the terminal, the messages (the last typesetting run's errors and warnings, and the app's notes),
/// and git.
final class BottomPanel: NSView {
    let terminal = TerminalPanel()
    let messages = MessagesView()
    let git = GitPanel()
    private let tabs = NSSegmentedControl(labels: ["Terminal", "Messages", "Git"], trackingMode: .selectOne, target: nil, action: nil)
    private var typesetting: [Problem] = []
    private(set) var notes: [Problem] = []

    override init(frame: NSRect) {
        super.init(frame: frame)
        tabs.target = self; tabs.action = #selector(switched)
        tabs.selectedSegment = 0
        tabs.controlSize = .small
        tabs.font = Theme.font(11)
        tabs.segmentStyle = .texturedRounded
        terminal.header.title.isHidden = true
        terminal.header.addSubview(tabs)
        tabs.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([tabs.leadingAnchor.constraint(equalTo: terminal.header.leadingAnchor, constant: 8),
                                     tabs.centerYAnchor.constraint(equalTo: terminal.header.centerYAnchor)])
        for v in [terminal, messages, git] { v.translatesAutoresizingMaskIntoConstraints = false; addSubview(v) }
        NSLayoutConstraint.activate([
            terminal.leadingAnchor.constraint(equalTo: leadingAnchor), terminal.trailingAnchor.constraint(equalTo: trailingAnchor),
            terminal.topAnchor.constraint(equalTo: topAnchor), terminal.bottomAnchor.constraint(equalTo: bottomAnchor),
            messages.leadingAnchor.constraint(equalTo: leadingAnchor), messages.trailingAnchor.constraint(equalTo: trailingAnchor),
            messages.topAnchor.constraint(equalTo: terminal.header.bottomAnchor), messages.bottomAnchor.constraint(equalTo: bottomAnchor),
            git.leadingAnchor.constraint(equalTo: leadingAnchor), git.trailingAnchor.constraint(equalTo: trailingAnchor),
            git.topAnchor.constraint(equalTo: terminal.header.bottomAnchor), git.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
        messages.isHidden = true
        git.isHidden = true
    }
    required init?(coder: NSCoder) { fatalError() }

    @objc private func switched() { show(tab: tabs.selectedSegment) }

    /// 0 the terminal, 1 the messages, 2 git.
    func show(tab: Int) {
        tabs.selectedSegment = tab
        messages.isHidden = tab != 1
        git.isHidden = tab != 2
        terminal.setTerminalHidden(tab != 0)
        if tab == 2 { git.refresh() }
    }

    /// The errors and warnings of the last typesetting run (they replace the run before's).
    func setProblems(_ list: [Problem]) {
        typesetting = list
        update()
    }

    /// A note from the app, newest first under the typesetting run's problems.
    func note(_ text: String, level: Problem.Level = .info, file: String? = nil, line: Int? = nil) {
        notes.insert(Problem(level: level, file: file, line: line, message: text, when: Date()), at: 0)
        if notes.count > 300 { notes.removeLast(notes.count - 300) }
        update()
    }

    func clearNotes() { notes = []; update() }

    private func update() {
        messages.set(typesetting, notes: notes)
        let all = typesetting + notes
        let errors = all.filter { $0.level == .error }.count, warnings = all.filter { $0.level == .warning || $0.level == .badbox }.count
        tabs.setLabel(errors > 0 ? "Messages (\(errors) error\(errors == 1 ? "" : "s"))" : warnings > 0 ? "Messages (\(warnings))" : "Messages", forSegment: 1)
        tabs.sizeToFit()
    }
}

/// The messages: the last typesetting run's errors, warnings and overfull boxes, then the app's notes; clicking one
/// with a place shows its line.
final class MessagesView: NSView, NSTableViewDataSource, NSTableViewDelegate {
    private let table = NSTableView()
    private var items: [Problem] = []
    var onSelect: ((Problem) -> Void)?

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        Theme.layerColors(self) { $0.layer?.backgroundColor = Theme.codeBackground.cgColor }
        table.addTableColumn(NSTableColumn(identifier: .init("p")))
        table.headerView = nil
        table.rowSizeStyle = .small
        table.backgroundColor = .clear
        table.dataSource = self; table.delegate = self
        table.target = self; table.action = #selector(clicked)
        let scroll = NSScrollView()
        scroll.documentView = table; scroll.hasVerticalScroller = true; scroll.drawsBackground = false
        scroll.translatesAutoresizingMaskIntoConstraints = false
        addSubview(scroll)
        NSLayoutConstraint.activate([
            scroll.leadingAnchor.constraint(equalTo: leadingAnchor), scroll.trailingAnchor.constraint(equalTo: trailingAnchor),
            scroll.topAnchor.constraint(equalTo: topAnchor), scroll.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
    }
    required init?(coder: NSCoder) { fatalError() }

    func set(_ p: [Problem], notes: [Problem]) {
        let order: [Problem.Level: Int] = [.error: 0, .warning: 1, .badbox: 2, .info: 3]
        items = p.sorted { (order[$0.level] ?? 3) < (order[$1.level] ?? 3) } + notes
        table.reloadData()
    }

    private static let clock: DateFormatter = { let f = DateFormatter(); f.dateFormat = "HH:mm"; return f }()

    func numberOfRows(in t: NSTableView) -> Int { max(items.count, 1) }

    func tableView(_ t: NSTableView, viewFor col: NSTableColumn?, row: Int) -> NSView? {
        let v = NSTableCellView()
        let (sym, tint, text, place): (String, NSColor, String, String) = items.isEmpty
            ? ("checkmark.circle", .systemGreen, "No messages.", "")
            : { let p = items[row]
                let sym = ["error": "xmark.octagon", "warning": "exclamationmark.triangle", "badbox": "rectangle.compress.vertical"][p.level.rawValue] ?? "info.circle"
                let tint: NSColor = p.level == .error ? .systemRed : p.level == .warning ? .systemOrange : p.level == .info ? Theme.accent : .secondaryLabelColor
                return (sym, tint, p.message,
                        ([p.file, p.line.map { "line \($0)" }] + [p.when.map { Self.clock.string(from: $0) }]).compactMap { $0 }.joined(separator: ", ")) }()
        let i = NSImageView(image: NSImage(systemSymbolName: sym, accessibilityDescription: nil) ?? NSImage()); i.contentTintColor = tint
        let l = NSTextField(labelWithString: text); l.font = Theme.font(12); l.lineBreakMode = .byTruncatingTail
        let w = NSTextField(labelWithString: place); w.font = Theme.mono(10.5); w.textColor = .secondaryLabelColor
        w.setContentCompressionResistancePriority(.required, for: .horizontal)
        l.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        for s in [i, l, w] { s.translatesAutoresizingMaskIntoConstraints = false; v.addSubview(s) }
        NSLayoutConstraint.activate([
            i.leadingAnchor.constraint(equalTo: v.leadingAnchor, constant: 10), i.centerYAnchor.constraint(equalTo: v.centerYAnchor),
            l.leadingAnchor.constraint(equalTo: i.trailingAnchor, constant: 6), l.centerYAnchor.constraint(equalTo: v.centerYAnchor),
            w.leadingAnchor.constraint(greaterThanOrEqualTo: l.trailingAnchor, constant: 10),
            w.trailingAnchor.constraint(equalTo: v.trailingAnchor, constant: -10), w.centerYAnchor.constraint(equalTo: v.centerYAnchor),
        ])
        return v
    }

    @objc private func clicked() {
        let r = table.clickedRow
        if items.indices.contains(r) { onSelect?(items[r]) }
    }
}
