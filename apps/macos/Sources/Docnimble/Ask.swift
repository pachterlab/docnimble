import AppKit

/// ✦ Ask for the source pane: a popover by the selected LaTeX with a request field and the page's quick requests.
/// (The page has its own, in page.html.)
final class AskPopover: NSObject, NSPopoverDelegate, NSTextFieldDelegate {
    private static var open: AskPopover?
    private let popover = NSPopover()
    private let field = NSTextField()
    private let send: (String, Bool) -> Void

    /// The quick requests: their label, the request, and whether the agent may edit.
    static let chips: [(String, String, Bool)] = [
        ("Tighten", "Tighten this passage without changing its meaning.", false),
        ("Fix grammar", "Fix grammar, spelling and punctuation in this passage, and change nothing else.", false),
        ("Clarify", "Rewrite this passage so it is clearer.", false),
        ("Check the maths", "Check the mathematics and the reasoning in this passage, and fix any errors you find.", false),
        ("Explain", "Explain this passage to me. Don't edit the file.", true),
    ]

    static func show(near view: NSTextView, range: NSRange, send: @escaping (String, Bool) -> Void) {
        open?.popover.close()
        let a = AskPopover(send: send)
        open = a
        var rect = NSRect(x: 0, y: 0, width: 1, height: 1)
        if let lm = view.layoutManager, let tc = view.textContainer {
            let glyphs = lm.glyphRange(forCharacterRange: NSRange(location: range.location, length: min(range.length, 1)), actualCharacterRange: nil)
            rect = lm.boundingRect(forGlyphRange: glyphs, in: tc).offsetBy(dx: view.textContainerOrigin.x, dy: view.textContainerOrigin.y)
        }
        a.popover.show(relativeTo: rect.intersection(view.visibleRect).isEmpty ? NSRect(x: view.visibleRect.midX, y: view.visibleRect.minY + 40, width: 1, height: 1) : rect,
                       of: view, preferredEdge: .maxY)
        a.popover.contentViewController?.view.window?.makeFirstResponder(a.field)
    }

    private init(send: @escaping (String, Bool) -> Void) {
        self.send = send
        super.init()
        let title = NSTextField(labelWithString: "Ask the agent")
        title.font = Theme.font(12, .semibold)
        let hint = NSTextField(labelWithString: "↩ to send · Esc to cancel")
        hint.font = Theme.font(11); hint.textColor = .secondaryLabelColor
        field.placeholderString = "What should it do with this passage?"
        field.delegate = self
        field.target = self; field.action = #selector(sendTyped)
        field.widthAnchor.constraint(equalToConstant: 360).isActive = true
        let chips = NSStackView(views: Self.chips.enumerated().map { i, c in
            let b = NSButton(title: c.0, target: self, action: #selector(chip(_:)))
            b.bezelStyle = .inline; b.controlSize = .small; b.tag = i
            return b
        })
        chips.spacing = 6
        let head = NSStackView(views: [title, NSView(), hint])
        let stack = NSStackView(views: [head, field, chips])
        stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 8
        stack.edgeInsets = NSEdgeInsets(top: 12, left: 14, bottom: 12, right: 14)
        head.widthAnchor.constraint(equalTo: field.widthAnchor).isActive = true
        let vc = NSViewController()
        vc.view = stack
        popover.contentViewController = vc
        popover.behavior = .transient
        popover.delegate = self
    }

    @objc private func sendTyped() {
        let p = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !p.isEmpty else { return }
        popover.close()
        send(p, false)
    }

    @objc private func chip(_ b: NSButton) {
        let c = Self.chips[b.tag]
        popover.close()
        send(c.1, c.2)
    }

    func popoverDidClose(_ n: Notification) { if Self.open === self { Self.open = nil } }
}
