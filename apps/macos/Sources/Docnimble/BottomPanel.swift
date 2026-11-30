import AppKit

/// Under the panes: the terminal, the problems of the last typesetting run, and git.
final class BottomPanel: NSView {
    let terminal = TerminalPanel()
    let problems = ProblemsView()
    let git = GitPanel()
    private let tabs = NSSegmentedControl(labels: ["Terminal", "Problems", "Git"], trackingMode: .selectOne, target: nil, action: nil)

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
        for v in [terminal, problems, git] { v.translatesAutoresizingMaskIntoConstraints = false; addSubview(v) }
        NSLayoutConstraint.activate([
            terminal.leadingAnchor.constraint(equalTo: leadingAnchor), terminal.trailingAnchor.constraint(equalTo: trailingAnchor),
            terminal.topAnchor.constraint(equalTo: topAnchor), terminal.bottomAnchor.constraint(equalTo: bottomAnchor),
            problems.leadingAnchor.constraint(equalTo: leadingAnchor), problems.trailingAnchor.constraint(equalTo: trailingAnchor),
            problems.topAnchor.constraint(equalTo: terminal.header.bottomAnchor), problems.bottomAnchor.constraint(equalTo: bottomAnchor),
            git.leadingAnchor.constraint(equalTo: leadingAnchor), git.trailingAnchor.constraint(equalTo: trailingAnchor),
            git.topAnchor.constraint(equalTo: terminal.header.bottomAnchor), git.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
        problems.isHidden = true
        git.isHidden = true
    }
    required init?(coder: NSCoder) { fatalError() }

    @objc private func switched() { show(tab: tabs.selectedSegment) }

    func show(problems p: Bool) { show(tab: p ? 1 : 0) }

    /// 0 the terminal, 1 the problems, 2 git.
    func show(tab: Int) {
        tabs.selectedSegment = tab
        problems.isHidden = tab != 1
        git.isHidden = tab != 2
        terminal.setTerminalHidden(tab != 0)
        if tab == 2 { git.refresh() }
    }

    func setProblems(_ list: [Problem]) {
        problems.set(list)
        let errors = list.filter { $0.level == .error }.count, warnings = list.count - errors
        tabs.setLabel(list.isEmpty ? "Problems" : "Problems (\(errors > 0 ? "\(errors) error\(errors == 1 ? "" : "s")" : "\(warnings)"))", forSegment: 1)
        tabs.sizeToFit()
    }
}

/// The problems of the last typesetting run; clicking one shows its line.
final class ProblemsView: NSView, NSTableViewDataSource, NSTableViewDelegate {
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

    func set(_ p: [Problem]) {
        let order: [Problem.Level: Int] = [.error: 0, .warning: 1, .badbox: 2]
        items = p.sorted { (order[$0.level] ?? 3) < (order[$1.level] ?? 3) }
        table.reloadData()
    }

    func numberOfRows(in t: NSTableView) -> Int { max(items.count, 1) }

    func tableView(_ t: NSTableView, viewFor col: NSTableColumn?, row: Int) -> NSView? {
        let v = NSTableCellView()
        let (sym, tint, text, place): (String, NSColor, String, String) = items.isEmpty
            ? ("checkmark.circle", .systemGreen, "No problems in the last typesetting run.", "")
            : { let p = items[row]
                return (p.level == .error ? "xmark.octagon" : p.level == .warning ? "exclamationmark.triangle" : "rectangle.compress.vertical",
                        p.level == .error ? .systemRed : p.level == .warning ? .systemOrange : .secondaryLabelColor, p.message,
                        [p.file, p.line.map { "line \($0)" }].compactMap { $0 }.joined(separator: ", ")) }()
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
