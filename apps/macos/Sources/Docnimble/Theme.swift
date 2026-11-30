import AppKit

enum Theme {
    static let accent = NSColor(srgbRed: 0.184, green: 0.435, blue: 0.871, alpha: 1)          // #2F6FDE
    static let codeBackground = dynamic(light: NSColor(srgbRed: 0.988, green: 0.988, blue: 0.988, alpha: 1),
                                        dark: NSColor(srgbRed: 0.118, green: 0.118, blue: 0.125, alpha: 1))
    /// Header strips above the panes.
    static let barBackground = dynamic(light: NSColor(srgbRed: 0.945, green: 0.945, blue: 0.950, alpha: 1),
                                       dark: NSColor(srgbRed: 0.165, green: 0.165, blue: 0.175, alpha: 1))
    static let separator = dynamic(light: NSColor(white: 0.84, alpha: 1), dark: NSColor(white: 0.24, alpha: 1))

    static func dynamic(light: NSColor, dark: NSColor) -> NSColor {
        NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light }
    }
    static func ink(_ alpha: CGFloat) -> NSColor { dynamic(light: NSColor(white: 0, alpha: alpha), dark: NSColor(white: 1, alpha: alpha)) }

    /// Run `apply` now and again whenever light/dark changes (for colours a layer or a view keeps resolved).
    static func layerColors<V: NSView>(_ view: V, _ apply: @escaping (V) -> Void) {
        AppearanceWatch.shared.add(view) { [weak view] in if let v = view { apply(v) } }
    }

    static func font(_ size: CGFloat, _ weight: NSFont.Weight = .regular) -> NSFont { .systemFont(ofSize: size, weight: weight) }
    static func mono(_ size: CGFloat) -> NSFont { .monospacedSystemFont(ofSize: size, weight: .regular) }
}

private final class AppearanceWatch {
    static let shared = AppearanceWatch()
    private struct Entry { weak var view: NSView?; let apply: () -> Void }
    private var entries: [Entry] = []
    private var observation: NSKeyValueObservation?

    func add(_ view: NSView, _ apply: @escaping () -> Void) {
        entries.removeAll { $0.view == nil }
        entries.append(Entry(view: view, apply: apply))
        view.effectiveAppearance.performAsCurrentDrawingAppearance(apply)
        if observation == nil {
            observation = NSApp.observe(\.effectiveAppearance) { [weak self] _, _ in
                // the views' own effective appearance updates after the app's
                DispatchQueue.main.async { self?.refresh() }
            }
        }
    }

    private func refresh() {
        entries.removeAll { $0.view == nil }
        for e in entries { e.view?.effectiveAppearance.performAsCurrentDrawingAppearance(e.apply) }
    }
}

/// A borderless symbol button for the pane headers.
func barButton(_ symbol: String, _ tip: String, _ target: AnyObject, _ sel: Selector) -> NSButton {
    let b = NSButton(image: NSImage(systemSymbolName: symbol, accessibilityDescription: tip) ?? NSImage(), target: target, action: sel)
    b.isBordered = false; b.toolTip = tip; b.contentTintColor = Theme.ink(0.6)
    b.symbolConfiguration = .init(pointSize: 11, weight: .medium)
    return b
}

/// A pane's header strip: a title on the left, `items` on the right.
final class PaneHeader: NSView {
    let title = NSTextField(labelWithString: "")
    let items = NSStackView()

    init(_ text: String) {
        super.init(frame: .zero)
        wantsLayer = true
        Theme.layerColors(self) { $0.layer?.backgroundColor = Theme.barBackground.cgColor }
        title.stringValue = text
        title.font = Theme.font(11, .semibold)
        title.textColor = .secondaryLabelColor
        title.lineBreakMode = .byTruncatingMiddle
        items.spacing = 10; items.alignment = .centerY
        let line = NSBox(); line.boxType = .custom; line.borderWidth = 0; line.fillColor = Theme.separator
        for v in [title, items, line] { v.translatesAutoresizingMaskIntoConstraints = false; addSubview(v) }
        title.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        NSLayoutConstraint.activate([
            heightAnchor.constraint(equalToConstant: 28),
            title.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10), title.centerYAnchor.constraint(equalTo: centerYAnchor),
            items.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10), items.centerYAnchor.constraint(equalTo: centerYAnchor),
            title.trailingAnchor.constraint(lessThanOrEqualTo: items.leadingAnchor, constant: -10),
            line.leadingAnchor.constraint(equalTo: leadingAnchor), line.trailingAnchor.constraint(equalTo: trailingAnchor),
            line.bottomAnchor.constraint(equalTo: bottomAnchor), line.heightAnchor.constraint(equalToConstant: 1),
        ])
    }
    required init?(coder: NSCoder) { fatalError() }
}
