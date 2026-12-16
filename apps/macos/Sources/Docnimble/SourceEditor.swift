import AppKit

/// The LaTeX source pane: a plain-text editor with LaTeX colouring and line numbers.
final class SourceEditor: NSView, NSTextViewDelegate, NSTextStorageDelegate {
    let scroll = NSTextView.scrollableTextView()
    var text: NSTextView { scroll.documentView as! NSTextView }
    /// The user typed (not `setText`).
    var onEdit: (() -> Void)?
    /// The caret moved: its offset in the file (UTF-16, the page's offsets too).
    var onCaret: ((Int) -> Void)?
    /// The selected text (nil when nothing is selected), to count its words.
    var onSelection: ((String?) -> Void)?
    private var settingText = false
    private var caretWork: DispatchWorkItem?
    /// Each file keeps its own undo history while the pane shows another.
    private var undoManagers: [String: UndoManager] = [:]
    private(set) var path = ""
    /// Lines of the file shown with a problem (from the last typesetting run): line -> error?
    var marks: [Int: Bool] = [:] { didSet { showMarks() } }

    override init(frame: NSRect) {
        super.init(frame: frame)
        let tv = text
        tv.isRichText = false
        tv.importsGraphics = false
        tv.allowsUndo = true
        tv.usesFindBar = true
        tv.isIncrementalSearchingEnabled = true
        tv.isAutomaticQuoteSubstitutionEnabled = false
        tv.isAutomaticDashSubstitutionEnabled = false
        tv.isAutomaticTextReplacementEnabled = false
        tv.isAutomaticSpellingCorrectionEnabled = false
        // spelling and grammar, but not of LaTeX's commands, maths and comments (textView(_:didCheckTextIn:...))
        tv.isContinuousSpellCheckingEnabled = true
        tv.isGrammarCheckingEnabled = true
        tv.smartInsertDeleteEnabled = false
        tv.font = Theme.mono(Highlighter.size)
        tv.textContainerInset = NSSize(width: 6, height: 10)
        tv.delegate = self
        tv.textStorage?.delegate = self
        tv.typingAttributes = Highlighter.base
        Theme.layerColors(self) { v in
            v.text.backgroundColor = Theme.codeBackground
            v.text.insertionPointColor = Theme.accent
            v.rehighlightAll()
        }
        // the source's size, the same in every window (View ▸ Zoom In, and the buttons above the source)
        NotificationCenter.default.addObserver(forName: Highlighter.sizeChanged, object: nil, queue: .main) { [weak self] _ in self?.applySize() }
        scroll.hasVerticalRuler = true
        scroll.verticalRulerView = LineNumbers(textView: tv, editor: self)
        scroll.rulersVisible = true
        scroll.drawsBackground = false
        scroll.translatesAutoresizingMaskIntoConstraints = false
        addSubview(scroll)
        NSLayoutConstraint.activate([
            scroll.leadingAnchor.constraint(equalTo: leadingAnchor), scroll.trailingAnchor.constraint(equalTo: trailingAnchor),
            scroll.topAnchor.constraint(equalTo: topAnchor), scroll.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
    }
    required init?(coder: NSCoder) { fatalError() }

    var string: String { text.string }

    /// Wrap the selection in `before`…`after` (the placeholder when nothing is selected), or take the wrapping off
    /// when it is already around it: one edit, undone with ⌘Z. What was wrapped stays selected.
    func wrap(_ before: String, _ after: String, placeholder: String = "") {
        let ns = text.string as NSString, r = text.selectedRange()
        let b = (before as NSString).length, a = (after as NSString).length
        let sel = ns.substring(with: r)
        // \textbf{x} with x selected, or with all of it selected: back to x
        if r.location >= b, NSMaxRange(r) + a <= ns.length,
           ns.substring(with: NSRange(location: r.location - b, length: b)) == before, ns.substring(with: NSRange(location: NSMaxRange(r), length: a)) == after {
            replace(NSRange(location: r.location - b, length: r.length + b + a), with: sel, select: (r.location - b, r.length)); return
        }
        if r.length >= b + a, sel.hasPrefix(before), sel.hasSuffix(after) {
            let inner = ns.substring(with: NSRange(location: r.location + b, length: r.length - b - a))
            replace(r, with: inner, select: (r.location, (inner as NSString).length)); return
        }
        let inner = r.length > 0 ? sel : placeholder
        replace(r, with: before + inner + after, select: (r.location + b, (inner as NSString).length))
    }

    /// The selection as an environment on lines of its own (`item`: put before each of its lines, as \item).
    func environment(_ env: String, placeholder: String, item: String = "") {
        let ns = text.string as NSString, r = text.selectedRange()
        let sel = r.length > 0 ? ns.substring(with: r) : placeholder
        let body = item.isEmpty ? sel : sel.components(separatedBy: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
            .map { "  " + item + $0.trimmingCharacters(in: .whitespaces) }.joined(separator: "\n")
        let lead = r.location > 0 && ns.character(at: r.location - 1) != 10 ? "\n" : ""
        let open = lead + "\\begin{\(env)}\n"
        replace(r, with: open + body + "\n\\end{\(env)}", select: (r.location + (open as NSString).length, (body as NSString).length))
    }

    /// Text at the caret (replacing the selection), with the caret after it.
    func insert(_ s: String) { replace(text.selectedRange(), with: s, select: (text.selectedRange().location + (s as NSString).length, 0)) }

    private func replace(_ r: NSRange, with s: String, select: (Int, Int)) {
        text.insertText(s, replacementRange: r)
        text.setSelectedRange(NSRange(location: select.0, length: select.1))
    }

    /// Show another file (its own undo history comes with it).
    func show(_ p: String, text s: String) {
        path = p
        marks = [:]
        settingText = true
        text.string = s
        settingText = false
        rehighlightAll()
        text.setSelectedRange(NSRange(location: 0, length: 0))
        text.scrollRangeToVisible(NSRange(location: 0, length: 0))
        scroll.verticalRulerView?.needsDisplay = true
    }

    func undoManager(for view: NSTextView) -> UndoManager? {
        if let u = undoManagers[path] { return u }
        let u = UndoManager()
        undoManagers[path] = u
        return u
    }

    /// The offset in the file where a line (from 1) starts.
    func offset(ofLine n: Int) -> Int {
        let s = text.string as NSString
        var line = 1, i = 0
        while line < n, i < s.length {
            let r = s.lineRange(for: NSRange(location: i, length: 0))
            i = NSMaxRange(r); line += 1
        }
        return min(i, s.length)
    }

    /// The line (from 1) of an offset.
    func line(at offset: Int) -> Int {
        let s = text.string as NSString
        var line = 1
        s.enumerateSubstrings(in: NSRange(location: 0, length: min(offset, s.length)), options: [.byLines, .substringNotRequired]) { _, _, _, _ in line += 1 }
        return line
    }

    /// Select a line and scroll it into view.
    func reveal(line n: Int) {
        let s = text.string as NSString
        let at = offset(ofLine: n)
        reveal(s.lineRange(for: NSRange(location: at, length: 0)))
    }

    private func showMarks() {
        guard let lm = text.layoutManager else { return }
        let s = text.string as NSString
        lm.removeTemporaryAttribute(.backgroundColor, forCharacterRange: NSRange(location: 0, length: s.length))
        for (n, isError) in marks {
            let r = s.lineRange(for: NSRange(location: offset(ofLine: n), length: 0))
            lm.addTemporaryAttribute(.backgroundColor, value: (isError ? NSColor.systemRed : NSColor.systemOrange).withAlphaComponent(0.13), forCharacterRange: r)
        }
        scroll.verticalRulerView?.needsDisplay = true
    }

    /// Spelling and grammar results outside LaTeX's commands, environment names, maths, comments and labels.
    func textView(_ view: NSTextView, didCheckTextIn range: NSRange, types: NSTextCheckingTypes, options: [NSSpellChecker.OptionKey: Any],
                  results: [NSTextCheckingResult], orthography: NSOrthography, wordCount: Int) -> [NSTextCheckingResult] {
        let s = view.string
        let ns = s as NSString
        let scope = ns.lineRange(for: range)
        var skip: [NSRange] = []
        for re in Highlighter.unchecked { skip += re.matches(in: s, range: scope).map(\.range) }
        return results.filter { r in
            guard r.resultType == .spelling || r.resultType == .grammar else { return true }
            return !skip.contains { NSIntersectionRange($0, r.range).length > 0 }
        }
    }

    /// Replace the text, keeping the caret and the scroll position (the file was saved from the page or changed
    /// on disk). The change can be undone like an edit.
    func setText(_ s: String, undoable: Bool = true) {
        guard s != text.string else { return }
        settingText = true
        defer { settingText = false }
        let sel = text.selectedRange()
        let visible = scroll.contentView.bounds.origin
        let all = NSRange(location: 0, length: (text.string as NSString).length)
        if undoable, text.shouldChangeText(in: all, replacementString: s) {
            text.textStorage?.replaceCharacters(in: all, with: s)
            text.didChangeText()
        } else {
            text.string = s
            text.undoManager?.removeAllActions()
        }
        rehighlightAll()
        let n = (s as NSString).length
        text.setSelectedRange(NSRange(location: min(sel.location, n), length: 0))
        scroll.contentView.scroll(to: visible)
        scroll.reflectScrolledClipView(scroll.contentView)
        scroll.verticalRulerView?.needsDisplay = true
    }

    /// Select a stretch of the file and scroll it into view (the page was clicked there).
    func reveal(_ range: NSRange) {
        let n = (text.string as NSString).length
        guard range.location <= n else { return }
        let r = NSRange(location: range.location, length: min(range.length, n - range.location))
        text.scrollRangeToVisible(r)
        text.showFindIndicator(for: r)
        text.setSelectedRange(NSRange(location: r.location, length: 0))
    }

    /// Put the caret at `offset` and light up the row it is on, as the source pane wraps it (a paragraph written as
    /// one long line lights up one row, not all of it).
    func revealRow(at offset: Int) {
        let n = (text.string as NSString).length
        let at = max(0, min(offset, n))
        var row = NSRange(location: at, length: 0)
        if let lm = text.layoutManager, n > 0 {
            let glyph = lm.glyphIndexForCharacter(at: min(at, n - 1))
            var fragment = NSRange()
            lm.lineFragmentRect(forGlyphAt: glyph, effectiveRange: &fragment)
            row = lm.characterRange(forGlyphRange: fragment, actualGlyphRange: nil)
            // without the line break at its end
            let s = text.string as NSString
            while row.length > 0, let c = Unicode.Scalar(s.character(at: NSMaxRange(row) - 1)), CharacterSet.newlines.contains(c) { row.length -= 1 }
        }
        text.scrollRangeToVisible(row)
        if row.length > 0 { text.showFindIndicator(for: row) }
        text.setSelectedRange(NSRange(location: at, length: 0))
    }

    /// Select a stretch (shown while the page has the focus) and scroll to where it starts.
    func select(_ range: NSRange) {
        let n = (text.string as NSString).length
        guard range.location <= n else { return }
        let r = NSRange(location: range.location, length: min(range.length, n - range.location))
        text.setSelectedRange(r)
        text.scrollRangeToVisible(NSRange(location: r.location, length: 0))
    }

    func focus() { window?.makeFirstResponder(text) }

    // MARK: NSTextViewDelegate

    func textDidChange(_ n: Notification) {
        if !settingText { onEdit?() }
        scroll.verticalRulerView?.needsDisplay = true
    }

    func textViewDidChangeSelection(_ n: Notification) {
        guard !settingText, window?.firstResponder === text else { return }
        let r = text.selectedRange()
        onSelection?(r.length > 0 ? (text.string as NSString).substring(with: r) : nil)
        caretWork?.cancel()
        let w = DispatchWorkItem { [weak self] in
            guard let self = self else { return }
            self.onCaret?(self.text.selectedRange().location)
        }
        caretWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: w)
    }

    // MARK: colouring

    func textStorage(_ ts: NSTextStorage, didProcessEditing editedMask: NSTextStorageEditActions, range: NSRange, changeInLength delta: Int) {
        guard editedMask.contains(.editedCharacters) else { return }
        let s = ts.string as NSString
        // the edited lines, and a few around them for an environment's name or a comment
        let lines = s.lineRange(for: range)
        Highlighter.apply(to: ts, in: lines)
    }

    /// Draw the text at the size now chosen (Highlighter.size), keeping the same place in view.
    private func applySize() {
        let first = text.layoutManager.map { lm in
            lm.characterRange(forGlyphRange: lm.glyphRange(forBoundingRect: scroll.contentView.bounds, in: text.textContainer!), actualGlyphRange: nil).location
        } ?? 0
        text.font = Theme.mono(Highlighter.size)
        text.typingAttributes = Highlighter.base
        rehighlightAll()
        (scroll.verticalRulerView as? LineNumbers)?.resize()
        if let lm = text.layoutManager, let tc = text.textContainer, first > 0 {
            let r = lm.boundingRect(forGlyphRange: lm.glyphRange(forCharacterRange: NSRange(location: first, length: 0), actualCharacterRange: nil), in: tc)
            scroll.contentView.scroll(to: NSPoint(x: 0, y: max(0, r.minY)))
            scroll.reflectScrolledClipView(scroll.contentView)
        }
    }

    func rehighlightAll() {
        guard let ts = text.textStorage else { return }
        ts.beginEditing()
        Highlighter.apply(to: ts, in: NSRange(location: 0, length: ts.length))
        ts.endEditing()
    }
}

/// LaTeX colouring: commands, environments, maths, comments.
enum Highlighter {
    /// The source's font size: 12.5 points at 100%, kept between launches.
    static let defaultSize: CGFloat = 12.5
    static let sizes: [CGFloat] = [8, 9, 10, 11, 12, 12.5, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32]
    static let sizeChanged = Notification.Name("DocnimbleSourceSize")
    static var size: CGFloat {
        get { let v = UserDefaults.standard.double(forKey: "zoom.source"); return v >= 6 && v <= 48 ? CGFloat(v) : defaultSize }
        set { UserDefaults.standard.set(Double(newValue), forKey: "zoom.source"); NotificationCenter.default.post(name: sizeChanged, object: nil) }
    }
    /// One step bigger (+1), smaller (-1), or back to the usual size (0).
    static func zoom(_ step: Int) {
        let now = size
        if step == 0 { size = defaultSize }
        else if step > 0 { size = sizes.first { $0 > now + 0.01 } ?? now }
        else { size = sizes.last { $0 < now - 0.01 } ?? now }
    }
    static var base: [NSAttributedString.Key: Any] {
        [.font: Theme.mono(Highlighter.size), .foregroundColor: NSColor.textColor]
    }
    private static let command = try! NSRegularExpression(pattern: #"\\(?:[A-Za-z@]+\*?|.)"#)
    private static let env = try! NSRegularExpression(pattern: #"\\(begin|end)\{([^}]*)\}"#)
    private static let math = try! NSRegularExpression(pattern: #"\$\$[\s\S]*?\$\$|(?<!\\)\$(?:\\.|[^$\\])+\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]"#)
    private static let comment = try! NSRegularExpression(pattern: #"(?<!\\)%.*$"#, options: [.anchorsMatchLines])
    private static let braces = try! NSRegularExpression(pattern: #"(?<!\\)[{}\[\]]"#)
    /// What spelling skips: commands, arguments that name things (labels, keys, files, environments), maths, comments.
    static let unchecked: [NSRegularExpression] = [
        command, math, comment,
        try! NSRegularExpression(pattern: #"\\(begin|end|label|ref|eqref|cite[a-z]*|input|include|includegraphics|usepackage|documentclass|bibliography(style)?|url|href|newcommand|renewcommand|definechangesauthor)\*?(\[[^\]]*\])?\{[^}]*\}"#),
        try! NSRegularExpression(pattern: #"\[[^\]\n]*=[^\]\n]*\]"#),
    ]

    static let commandColor = Theme.dynamic(light: NSColor(srgbRed: 0.10, green: 0.33, blue: 0.75, alpha: 1),
                                            dark: NSColor(srgbRed: 0.45, green: 0.66, blue: 1.0, alpha: 1))
    static let envColor = Theme.dynamic(light: NSColor(srgbRed: 0.55, green: 0.18, blue: 0.62, alpha: 1),
                                        dark: NSColor(srgbRed: 0.82, green: 0.56, blue: 0.95, alpha: 1))
    static let mathColor = Theme.dynamic(light: NSColor(srgbRed: 0.05, green: 0.47, blue: 0.30, alpha: 1),
                                         dark: NSColor(srgbRed: 0.45, green: 0.85, blue: 0.62, alpha: 1))
    static let commentColor = Theme.dynamic(light: NSColor(white: 0.52, alpha: 1), dark: NSColor(white: 0.52, alpha: 1))

    static func apply(to ts: NSTextStorage, in range: NSRange) {
        let s = ts.string
        ts.setAttributes(base, range: range)
        for m in math.matches(in: s, range: range) { ts.addAttribute(.foregroundColor, value: mathColor, range: m.range) }
        for m in command.matches(in: s, range: range) { ts.addAttribute(.foregroundColor, value: commandColor, range: m.range) }
        for m in env.matches(in: s, range: range) where m.numberOfRanges > 2 {
            ts.addAttribute(.foregroundColor, value: envColor, range: m.range(at: 2))
        }
        for m in braces.matches(in: s, range: range) { ts.addAttribute(.foregroundColor, value: NSColor.secondaryLabelColor, range: m.range) }
        for m in comment.matches(in: s, range: range) {
            ts.addAttribute(.foregroundColor, value: commentColor, range: m.range)
            ts.addAttribute(.font, value: NSFontManager.shared.convert(Theme.mono(Highlighter.size), toHaveTrait: .italicFontMask), range: m.range)
        }
    }
}

/// Line numbers beside the source.
final class LineNumbers: NSRulerView {
    private weak var tv: NSTextView?
    private weak var editor: SourceEditor?

    init(textView: NSTextView, editor e: SourceEditor) {
        tv = textView
        editor = e
        super.init(scrollView: textView.enclosingScrollView, orientation: .verticalRuler)
        clientView = textView
        resize()
        NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: textView.enclosingScrollView?.contentView,
                                               queue: .main) { [weak self] _ in self?.needsDisplay = true }
    }
    required init(coder: NSCoder) { fatalError() }

    /// The numbers' size follows the text's.
    var numberFont: NSFont { Theme.mono(max(8, (Highlighter.size * 0.8).rounded())) }
    func resize() { ruleThickness = max(40, (Highlighter.size * 3.2).rounded()); needsDisplay = true }

    override func drawHashMarksAndLabels(in rect: NSRect) {
        guard let tv = tv, let lm = tv.layoutManager, let tc = tv.textContainer else { return }
        Theme.codeBackground.setFill(); bounds.fill()
        let s = tv.string as NSString
        let attrs: [NSAttributedString.Key: Any] = [.font: numberFont, .foregroundColor: NSColor.tertiaryLabelColor]
        let visible = tv.enclosingScrollView?.contentView.bounds ?? tv.visibleRect
        let glyphs = lm.glyphRange(forBoundingRect: visible, in: tc)
        let chars = lm.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
        // the number of the first visible line
        var line = 1
        s.enumerateSubstrings(in: NSRange(location: 0, length: chars.location), options: [.byLines, .substringNotRequired]) { _, _, _, _ in line += 1 }
        var i = chars.location
        let offset = tv.textContainerInset.height - visible.origin.y
        repeat {
            let lineRange = s.lineRange(for: NSRange(location: i, length: 0))
            let g = lm.glyphIndexForCharacter(at: min(lineRange.location, max(0, s.length - 1)))
            var r = lm.lineFragmentRect(forGlyphAt: s.length == 0 ? 0 : g, effectiveRange: nil)
            r.origin.y += offset
            let label = "\(line)" as NSString
            let size = label.size(withAttributes: attrs)
            if let isError = editor?.marks[line] {
                (isError ? NSColor.systemRed : NSColor.systemOrange).setFill()
                NSBezierPath(ovalIn: NSRect(x: 5, y: r.minY + (r.height - 6) / 2, width: 6, height: 6)).fill()
            }
            label.draw(at: NSPoint(x: ruleThickness - size.width - 8, y: r.minY + (r.height - size.height) / 2), withAttributes: attrs)
            line += 1
            i = NSMaxRange(lineRange)
        } while i < NSMaxRange(chars) && i < s.length
    }
}
