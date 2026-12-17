import AppKit
import WebKit

/// The page pane: the document typeset and edited like a word processor (Resources/web: page.html, latex.js,
/// editor.js and KaTeX). Swift talks to it through `window.DN`; it answers through the "dn" message handler.
final class PageView: NSView, WKScriptMessageHandler, WKNavigationDelegate {
    let web: WKWebView
    var onDirty: (() -> Void)?
    /// The page was edited: the files it shows, as LaTeX ({path: text}).
    var onEdited: (([String: String]) -> Void)?
    /// The page was clicked on a block drawn from the source between these offsets of a file.
    var onReveal: ((String, Int, Int, Int) -> Void)?
    /// The headings ({index, level, num, text}) and the numbers of words and characters.
    var onOutline: (([[String: Any]], Int, Int) -> Void)?
    /// The words and characters selected on the page (nil: nothing is).
    var onSelection: (((words: Int, chars: Int)?) -> Void)?
    /// Where the page's selection is in the source: a file and offsets, or all of the main file.
    var onSourceSpan: ((_ file: String, _ from: Int, _ to: Int, _ all: Bool) -> Void)?
    /// A font chosen for the document (its family; "" for LaTeX's own).
    var onFont: ((String) -> Void)?
    /// A picture dropped or pasted on the page: its name and bytes.
    var onImage: ((String, Data) -> Void)?
    var onChooseFigure: (() -> Void)?
    /// Ask the agent: the request, whether it may edit, the passage's text, its file and its offsets there.
    var onAsk: ((String, Bool, String, String, Int, Int) -> Void)?
    private var ready = false
    private var queued: [() -> Void] = []

    override init(frame: NSRect) {
        let config = WKWebViewConfiguration()
        let controller = WKUserContentController()
        config.userContentController = controller
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        web = PageWebView(frame: .zero, configuration: config)
        super.init(frame: frame)
        controller.add(WeakHandler(self), name: "dn")
        web.navigationDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        if #available(macOS 13.3, *) { web.isInspectable = true }
        web.translatesAutoresizingMaskIntoConstraints = false
        addSubview(web)
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: leadingAnchor), web.trailingAnchor.constraint(equalTo: trailingAnchor),
            web.topAnchor.constraint(equalTo: topAnchor), web.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
        if let dir = Bundle.main.resourceURL?.appendingPathComponent("web"), FileManager.default.fileExists(atPath: dir.path) {
            // read access to the whole disk: a document's pictures can be anywhere
            web.loadFileURL(dir.appendingPathComponent("page.html"), allowingReadAccessTo: URL(fileURLWithPath: "/"))
        }
    }
    required init?(coder: NSCoder) { fatalError() }

    private func whenReady(_ f: @escaping () -> Void) { if ready { f() } else { queued.append(f) } }

    /// Draw the project's document: its main file, with the files it brings in and its bibliographies.
    /// `keep`: keep the scroll and the caret (drawn again after an edit in the source).
    func load(_ project: Project, me: [String: String], keep: Bool = false) {
        let folder = project.root
        let base = folder.absoluteString.hasSuffix("/") ? folder.absoluteString : folder.absoluteString + "/"
        var opts: [String: Any] = ["base": base, "keep": keep, "path": project.main, "files": project.texFiles,
                                   "bibs": project.bibFiles, "classes": project.styleFiles, "me": me, "zoom": DocumentController.pageZoom,
                                   "outside": DocumentController.suggestsOutsideEdits, "aux": project.externalAux]
        // the layout TeX reports for this preamble: now when known, else as soon as TeX has said (TeXLayout)
        let measured = TeXLayout.shared.cached(project)
        if let measured { opts["measured"] = measured }
        let tex = project.buffers[project.main]?.text ?? ""
        whenReady { [weak self] in
            guard let self else { return }
            self.web.callAsyncJavaScript("DN.load(tex, opts)", arguments: ["tex": tex, "opts": opts], in: nil, in: .page) { r in
                if case .failure(let e) = r { NSLog("load: \(e)") }
            }
        }
        if measured == nil {
            TeXLayout.shared.measure(project) { [weak self] m in
                self?.whenReady { [weak self] in
                    self?.web.callAsyncJavaScript("DN.setLayout(m)", arguments: ["m": m], in: nil, in: .page) { _ in }
                }
            }
        }
    }

    /// The page's edits not yet sent ({path: text}), now: before a save.
    func flush(_ done: @escaping ([String: String]?) -> Void) {
        guard ready else { done(nil); return }
        web.evaluateJavaScript("DN.flush()") { r, _ in done(r as? [String: String]) }
    }

    /// The file the page now shows.
    func serialize(_ done: @escaping (String?) -> Void) {
        whenReady { [weak self] in
            self?.web.evaluateJavaScript("DN.serialize()") { r, err in
                if let err { NSLog("serialize: \(err)") }
                done(r as? String)
            }
        }
    }

    /// Run `DN.<call>` with arguments and get back what it returns (a dictionary), once the page is ready.
    func request(_ js: String, _ args: [String: Any], _ done: @escaping ([String: Any]?, String?) -> Void) {
        whenReady { [weak self] in
            self?.web.callAsyncJavaScript("return " + js, arguments: args, in: nil, in: .page) { r in
                switch r {
                case .success(let v): done(v as? [String: Any], nil)
                case .failure(let e): NSLog("page: \(e)"); done(nil, "\(e)")
                }
            }
        }
    }

    /// Edits made outside (base and theirs: {tex, path, files, bibs}) marked on the page as suggestions by `author`.
    func suggest(base: [String: Any], theirs: [String: Any], author: [String: String], _ done: @escaping ([String: Any]?) -> Void) {
        request("DN.suggestFrom(base, theirs, author)", ["base": base, "theirs": theirs, "author": author]) { r, _ in done(r) }
    }

    /// The fonts the page's font menu offers: those installed, and Office's that Docnimble can install.
    func setFonts(installed: [String], office: [String]) {
        whenReady { [weak self] in
            self?.web.callAsyncJavaScript("DN.setFonts(installed, office, gyre)", arguments: ["installed": installed, "office": office,
                "gyre": Fonts.texGyre.map { [$0.0, $0.1] }], in: nil, in: .page) { r in
                if case .failure(let e) = r { NSLog("fonts: \(e)") }
            }
        }
    }

    /// Show the block at this offset of a file.
    func reveal(_ offset: Int, file: String) { whenReady { [weak self] in self?.call("DN.reveal(\(offset), \(Self.js(file)))") } }
    /// The page's zoom (1: the paper as wide as the pane).
    func setZoom(_ z: Double) { whenReady { [weak self] in self?.call("DN.setZoom(\(z))") } }
    func focus() { window?.makeFirstResponder(web); call("DN.focus()") }

    func call(_ js: String, _ done: ((Any?) -> Void)? = nil) {
        web.evaluateJavaScript(js) { r, err in
            if let err { NSLog("page: \(err)") }
            done?(r)
        }
    }

    /// A Swift string as a JavaScript string literal.
    static func js(_ s: String) -> String {
        let data = try! JSONSerialization.data(withJSONObject: [s], options: [.fragmentsAllowed])
        let arr = String(data: data, encoding: .utf8)!
        return String(arr.dropFirst().dropLast())
    }

    // MARK: messages from the page

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard let body = m.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "ready":
            ready = true
            let q = queued; queued = []
            q.forEach { $0() }
        case "dirty": onDirty?()
        case "edited": if let f = body["files"] as? [String: String] { onEdited?(f) }
        case "reveal":
            if let from = (body["from"] as? NSNumber)?.intValue, let to = (body["to"] as? NSNumber)?.intValue {
                onReveal?(body["file"] as? String ?? "", from, to, (body["at"] as? NSNumber)?.intValue ?? -1)
            }
        case "outline": onOutline?(body["items"] as? [[String: Any]] ?? [], (body["words"] as? NSNumber)?.intValue ?? 0, (body["chars"] as? NSNumber)?.intValue ?? 0)
        case "selection":
            let w = (body["words"] as? NSNumber)?.intValue ?? 0, c = (body["chars"] as? NSNumber)?.intValue ?? 0
            onSelection?(c > 0 ? (w, c) : nil)
            if c > 0 {
                let all = body["all"] as? Bool ?? false
                if all || body["from"] != nil {
                    onSourceSpan?(body["file"] as? String ?? "", (body["from"] as? NSNumber)?.intValue ?? 0, (body["to"] as? NSNumber)?.intValue ?? 0, all)
                }
            }
        case "font": onFont?(body["family"] as? String ?? "")
        case "outside":
            // the toolbar's "Agent edits as suggestions", for every window
            DocumentController.suggestsOutsideEdits = body["on"] as? Bool ?? true
            NotificationCenter.default.post(name: Settings.changed, object: nil)
        case "image":
            if let name = body["name"] as? String, let b64 = body["data"] as? String, let d = Data(base64Encoded: b64) { onImage?(name, d) }
        case "chooseFigure": onChooseFigure?()
        case "ask":
            onAsk?(body["prompt"] as? String ?? "", body["noEdit"] as? Bool ?? false, body["text"] as? String ?? "", body["file"] as? String ?? "",
                   (body["from"] as? NSNumber)?.intValue ?? -1, (body["to"] as? NSNumber)?.intValue ?? -1)
        case "open":
            if let s = body["url"] as? String, let u = URL(string: s), ["http", "https", "mailto"].contains(u.scheme ?? "") {
                NSWorkspace.shared.open(u)
            }
        default: break
        }
    }

    // only the page itself loads here; a link is opened by the page's ⌘-click
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(a.navigationType == .other || a.navigationType == .reload ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ w: WKWebView) {
        ready = false
        w.reload()
    }
}

/// The page's web view: Edit ▸ Select All (⌘A) selects the whole page, the title too; WebKit's own stays inside
/// the editable text.
private final class PageWebView: WKWebView {
    @objc override func selectAll(_ sender: Any?) { evaluateJavaScript("DN.selectAll()") }
}

/// The message handler, held weakly: WKUserContentController keeps its handlers.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ t: WKScriptMessageHandler) { target = t }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { target?.userContentController(c, didReceive: m) }
}
