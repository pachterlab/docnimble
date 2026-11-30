import AppKit

/// The sidebar: the document's outline (its headings, from the page) and the project's files.
final class Sidebar: NSView, NSTableViewDataSource, NSTableViewDelegate {
    enum Row {
        case group(String)
        case heading(index: Int, level: Int, num: String, text: String)
        case file(path: String, depth: Int, main: Bool, dirty: Bool, current: Bool)
    }
    private let table = NSTableView()
    private let scroll = NSScrollView()
    private var rows: [Row] = []
    private var outline: [(index: Int, level: Int, num: String, text: String)] = []
    private var files: [String] = []
    private var main = "", current = ""
    private var dirty = Set<String>()
    var onHeading: ((Int) -> Void)?
    var onFile: ((String) -> Void)?

    override init(frame: NSRect) {
        super.init(frame: frame)
        let col = NSTableColumn(identifier: .init("c"))
        table.addTableColumn(col)
        table.headerView = nil
        table.style = .sourceList
        table.rowSizeStyle = .small
        table.dataSource = self; table.delegate = self
        table.target = self; table.action = #selector(clicked)
        table.intercellSpacing = NSSize(width: 0, height: 1)
        scroll.documentView = table
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        scroll.translatesAutoresizingMaskIntoConstraints = false
        addSubview(scroll)
        NSLayoutConstraint.activate([
            scroll.leadingAnchor.constraint(equalTo: leadingAnchor), scroll.trailingAnchor.constraint(equalTo: trailingAnchor),
            scroll.topAnchor.constraint(equalTo: topAnchor), scroll.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
    }
    required init?(coder: NSCoder) { fatalError() }

    func setOutline(_ items: [[String: Any]]) {
        outline = items.map { ((($0["index"] as? NSNumber)?.intValue ?? 0), (($0["level"] as? NSNumber)?.intValue ?? 2),
                               $0["num"] as? String ?? "", $0["text"] as? String ?? "") }
        rebuild()
    }

    func setFiles(_ f: [String], main m: String, current c: String, dirty d: [String]) {
        files = f; main = m; current = c; dirty = Set(d)
        rebuild()
    }

    private func rebuild() {
        rows = [.group("Outline")]
        let top = outline.map(\.level).min() ?? 2
        rows += outline.map { .heading(index: $0.index, level: $0.level - top, num: $0.num, text: $0.text) }
        if outline.isEmpty { rows.append(.group("")) }
        rows.append(.group("Files"))
        rows += files.map { .file(path: $0, depth: $0.split(separator: "/").count - 1, main: $0 == main, dirty: dirty.contains($0), current: $0 == current) }
        table.reloadData()
    }

    func numberOfRows(in t: NSTableView) -> Int { rows.count }
    func tableView(_ t: NSTableView, isGroupRow row: Int) -> Bool { if case .group = rows[row] { return true }; return false }
    func tableView(_ t: NSTableView, shouldSelectRow row: Int) -> Bool { if case .group = rows[row] { return false }; return true }

    func tableView(_ t: NSTableView, viewFor col: NSTableColumn?, row: Int) -> NSView? {
        let v = NSTableCellView()
        let label = NSTextField(labelWithString: "")
        label.lineBreakMode = .byTruncatingTail
        label.translatesAutoresizingMaskIntoConstraints = false
        v.addSubview(label)
        var indent: CGFloat = 6
        switch rows[row] {
        case .group(let s):
            label.stringValue = s.uppercased(); label.font = Theme.font(10, .semibold); label.textColor = .tertiaryLabelColor
        case .heading(_, let level, let num, let text):
            label.stringValue = (num.isEmpty ? "" : num + "  ") + text
            label.font = Theme.font(12, level == 0 ? .medium : .regular)
            label.textColor = level == 0 ? .labelColor : .secondaryLabelColor
            indent += CGFloat(level) * 12
        case .file(let path, let depth, let main, let dirty, let current):
            let name = (path as NSString).lastPathComponent
            label.stringValue = (dirty ? "• " : "") + name + (main ? "  (main)" : "")
            label.font = Theme.font(12, current ? .semibold : .regular)
            let ext = (path as NSString).pathExtension.lowercased()
            label.textColor = Project.textTypes.contains(ext) ? .labelColor : .secondaryLabelColor
            label.toolTip = path
            indent += CGFloat(depth) * 12
            let icon = NSImageView(image: NSImage(systemSymbolName: Self.symbol(ext), accessibilityDescription: nil) ?? NSImage())
            icon.contentTintColor = .secondaryLabelColor
            icon.symbolConfiguration = .init(pointSize: 10, weight: .regular)
            icon.translatesAutoresizingMaskIntoConstraints = false
            v.addSubview(icon)
            NSLayoutConstraint.activate([icon.leadingAnchor.constraint(equalTo: v.leadingAnchor, constant: indent), icon.centerYAnchor.constraint(equalTo: v.centerYAnchor)])
            indent += 17
        }
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: v.leadingAnchor, constant: indent),
            label.trailingAnchor.constraint(lessThanOrEqualTo: v.trailingAnchor, constant: -4),
            label.centerYAnchor.constraint(equalTo: v.centerYAnchor),
        ])
        return v
    }

    private static func symbol(_ ext: String) -> String {
        switch ext {
        case "tex", "sty", "cls": return "doc.text"
        case "bib": return "books.vertical"
        case "png", "jpg", "jpeg", "gif", "tiff", "svg", "eps": return "photo"
        case "pdf": return "doc.richtext"
        default: return "doc"
        }
    }

    @objc private func clicked() {
        let r = table.clickedRow
        guard rows.indices.contains(r) else { return }
        switch rows[r] {
        case .heading(let index, _, _, _): onHeading?(index)
        case .file(let path, _, _, _, _): onFile?(path)
        case .group: break
        }
    }
}
