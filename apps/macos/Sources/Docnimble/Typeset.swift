import AppKit
import PDFKit

/// A message for the Messages tab: a LaTeX error or warning at a line of one of the project's files, or a note from
/// the app (typeset, exported, the agent's edits).
struct Problem {
    enum Level: String { case error, warning, badbox, info }
    let level: Level
    let file: String?          // project path, nil when the log doesn't say
    let line: Int?
    let message: String
    var when: Date? = nil
}

/// Typeset the document with latexmk (TeX Live or MacTeX).
final class Typesetter {
    private var process: Process?
    var isRunning: Bool { process?.isRunning == true }

    /// Run latexmk on the project's main file; `done` gets the PDF (nil when there is none) and the problems.
    func run(_ project: Project, done: @escaping (URL?, [Problem], String?) -> Void) {
        guard !isRunning else { return }
        guard let latexmk = Self.find("latexmk") else {
            done(nil, [], "latexmk wasn't found. Install MacTeX (tug.org/mactex) or TeX Live, then try again.")
            return
        }
        let file = project.mainURL
        let text = project.buffers[project.main]?.text ?? ""
        // fontspec and unicode-math need a Unicode engine
        let engine = text.range(of: #"\\usepackage(\[[^\]]*\])?\{[^}]*(fontspec|unicode-math)"#, options: .regularExpression) != nil
            ? "-lualatex" : "-pdf"
        let p = Process()
        p.executableURL = URL(fileURLWithPath: latexmk)
        p.arguments = [engine, "-interaction=nonstopmode", "-synctex=1", "-file-line-error", file.lastPathComponent]
        p.currentDirectoryURL = project.root
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = ([(latexmk as NSString).deletingLastPathComponent, "/Library/TeX/texbin", "/opt/homebrew/bin", "/usr/local/bin"]
            + (env["PATH"] ?? "/usr/bin:/bin").split(separator: ":").map(String.init)).joined(separator: ":")
        env["max_print_line"] = "10000"          // one log line per message, whatever its length
        p.environment = env
        let out = Pipe()
        p.standardOutput = out; p.standardError = out; p.standardInput = FileHandle.nullDevice
        var log = Data()
        let lock = NSLock()
        out.fileHandleForReading.readabilityHandler = { h in
            let d = h.availableData
            lock.lock(); log.append(d); lock.unlock()
        }
        p.terminationHandler = { [weak self] proc in
            out.fileHandleForReading.readabilityHandler = nil
            lock.lock(); log.append(out.fileHandleForReading.readDataToEndOfFile()); let output = String(decoding: log, as: UTF8.self); lock.unlock()
            DispatchQueue.main.async {
                self?.process = nil
                let pdf = file.deletingPathExtension().appendingPathExtension("pdf")
                let logFile = file.deletingPathExtension().appendingPathExtension("log")
                let logText = Project.read(logFile) ?? output
                let problems = Self.problems(in: logText, project: project)
                let made = FileManager.default.fileExists(atPath: pdf.path)
                let failed = proc.terminationStatus != 0 && !problems.contains { $0.level == .error }
                done(made ? pdf : nil, problems, failed ? output.split(separator: "\n").suffix(15).joined(separator: "\n") : nil)
            }
        }
        do { try p.run(); process = p } catch { done(nil, [], "Couldn't run latexmk: \(error.localizedDescription)") }
    }

    func stop() { process?.terminate() }

    /// The errors and warnings of a LaTeX log, each at its file and line. The file is the one open when the message
    /// came: the log opens a file with "(./name.tex" and closes it with ")".
    static func problems(in log: String, project: Project) -> [Problem] {
        var out: [Problem] = []
        var stack: [String] = []
        let lines = log.components(separatedBy: "\n")
        let fileOpen = try! NSRegularExpression(pattern: #"\((\.?/?[^\s()]+\.(tex|sty|cls|bbl|aux|toc|clo|cfg|def|fd|ltx))"#)
        func inProject(_ path: String) -> String? {
            let p = path.hasPrefix("./") ? String(path.dropFirst(2)) : path
            if p.hasPrefix("/") { let r = project.root.path + "/"; return p.hasPrefix(r) ? String(p.dropFirst(r.count)) : nil }
            return project.buffers[p] != nil || FileManager.default.fileExists(atPath: project.url(p).path) ? p : nil
        }
        var i = 0
        while i < lines.count {
            let l = lines[i]
            // track the files LaTeX opens and closes on this line: "(" with a file name opens one, ")" closes the
            // last "(" whether it named a file or not ("(Font)", "(see the transcript file)")
            let ns = l as NSString
            let opens = Dictionary(fileOpen.matches(in: l, range: NSRange(location: 0, length: ns.length)).map { ($0.range.location, ns.substring(with: $0.range(at: 1))) },
                                   uniquingKeysWith: { a, _ in a })
            for (k, ch) in l.utf16.enumerated() {
                if ch == 40 { stack.append(opens[k] ?? "") }          // (
                else if ch == 41, !stack.isEmpty { stack.removeLast() } // )
            }
            let current = stack.reversed().lazy.compactMap { inProject($0) }.first
            if let m = l.range(of: #"^(\.?/?[^:\s]+\.tex):(\d+): (.*)$"#, options: .regularExpression) {
                let s = String(l[m])
                let parts = s.split(separator: ":", maxSplits: 2).map(String.init)
                var msg = parts.count > 2 ? parts[2].trimmingCharacters(in: .whitespaces) : s
                if i + 1 < lines.count, lines[i + 1].hasPrefix("l.") == false, !lines[i + 1].isEmpty, msg.hasSuffix(".") == false, lines[i + 1].count < 120 {
                    msg += " " + lines[i + 1].trimmingCharacters(in: .whitespaces)
                }
                out.append(Problem(level: .error, file: inProject(parts[0]) ?? parts[0], line: Int(parts[1]), message: msg))
            } else if l.hasPrefix("! ") {
                var line: Int?
                for k in (i + 1)..<min(lines.count, i + 12) where lines[k].hasPrefix("l.") {
                    line = Int(lines[k].dropFirst(2).prefix { $0.isNumber }); break
                }
                out.append(Problem(level: .error, file: current, line: line, message: String(l.dropFirst(2))))
            } else if let r = l.range(of: #"(LaTeX|Package [A-Za-z]+|Class [A-Za-z]+) Warning: "#, options: .regularExpression) {
                var msg = String(l[r.upperBound...])
                var k = i + 1
                // a warning continues on lines indented to match "(package)"
                while k < lines.count, lines[k].hasPrefix("(") && lines[k].contains(")  ") || lines[k].hasPrefix("               ") { msg += " " + lines[k].trimmingCharacters(in: .whitespaces); k += 1 }
                let at = msg.range(of: #"on input line (\d+)"#, options: .regularExpression).map { Int(msg[$0].filter(\.isNumber)) } ?? nil
                if msg.hasPrefix("Label(s) may have changed") || msg.contains("Rerun to get") { i += 1; continue }
                out.append(Problem(level: .warning, file: current, line: at, message: msg.trimmingCharacters(in: CharacterSet(charactersIn: ". ")) + "."))
            } else if l.hasPrefix("Overfull \\hbox") || l.hasPrefix("Underfull \\hbox") || l.hasPrefix("Overfull \\vbox") {
                let at = l.range(of: #"lines? (\d+)"#, options: .regularExpression).map { Int(l[$0].filter(\.isNumber).prefix(6)) } ?? nil
                out.append(Problem(level: .badbox, file: current, line: at, message: String(l.prefix(120))))
            }
            i += 1
        }
        // one entry for each message at each place
        var seen = Set<String>()
        return out.filter { seen.insert("\($0.level)|\($0.file ?? "")|\($0.line ?? 0)|\($0.message)").inserted }
    }

    /// A TeX program on the usual paths.
    static func find(_ name: String) -> String? {
        let env = ProcessInfo.processInfo.environment["PATH"] ?? ""
        let dirs = ["/Library/TeX/texbin", "/opt/homebrew/bin", "/usr/local/bin", "/usr/texbin"] + env.split(separator: ":").map(String.init)
        return dirs.map { $0 + "/" + name }.first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    // MARK: SyncTeX

    /// The source line a point of the PDF was typeset from: (file URL, line).
    static func sourceAt(pdf: URL, page: Int, x: Double, y: Double) -> (URL, Int)? {
        guard let out = synctex(["edit", "-o", "\(page):\(x):\(y):\(pdf.path)"], in: pdf.deletingLastPathComponent()) else { return nil }
        var file: String?, line: Int?
        for l in out.split(separator: "\n") {
            if l.hasPrefix("Input:") { file = String(l.dropFirst(6)) }
            if l.hasPrefix("Line:"), line == nil { line = Int(l.dropFirst(5)) }
        }
        guard let f = file, let n = line, n > 0 else { return nil }
        return (URL(fileURLWithPath: f).standardizedFileURL, n)
    }

    /// Where a source line is in the PDF: (page index, box in PDF points, origin bottom-left).
    static func pdfAt(pdf: URL, file: URL, line: Int, pageHeight: (Int) -> Double) -> (Int, CGRect)? {
        guard let out = synctex(["view", "-i", "\(line):0:\(file.path)", "-o", pdf.path], in: pdf.deletingLastPathComponent()) else { return nil }
        var page: Int?, h = 0.0, v = 0.0, w = 0.0, ht = 0.0
        for l in out.split(separator: "\n") {
            let kv = l.split(separator: ":", maxSplits: 1).map(String.init)
            guard kv.count == 2 else { continue }
            switch kv[0] {
            case "Page": if page != nil { return finish() }; page = Int(kv[1])
            case "h": h = Double(kv[1]) ?? 0
            case "v": v = Double(kv[1]) ?? 0
            case "W": w = Double(kv[1]) ?? 0
            case "H": ht = Double(kv[1]) ?? 0
            default: break
            }
        }
        func finish() -> (Int, CGRect)? {
            guard let p = page else { return nil }
            let top = pageHeight(p - 1)
            return (p - 1, CGRect(x: h, y: top - v, width: max(w, 20), height: max(ht, 10)))
        }
        return finish()
    }

    private static func synctex(_ args: [String], in dir: URL) -> String? {
        guard let tool = find("synctex") else { return nil }
        let p = Process(), out = Pipe()
        p.executableURL = URL(fileURLWithPath: tool)
        p.arguments = args
        p.currentDirectoryURL = dir
        p.standardOutput = out; p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return nil }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return String(data: data, encoding: .utf8)
    }
}

/// The typeset PDF beside the page. ⌘-click (or double-click) a place to show its source.
final class PDFPane: NSView {
    let view = PDFSyncView()
    private(set) var url: URL?
    private let empty = NSTextField(labelWithString: "Typeset the document (⌘T) to see the PDF here.")
    var onSource: ((URL, Int) -> Void)?

    override init(frame: NSRect) {
        super.init(frame: frame)
        view.autoScales = true
        view.displaysPageBreaks = true
        view.backgroundColor = Theme.dynamic(light: NSColor(white: 0.9, alpha: 1), dark: NSColor(white: 0.12, alpha: 1))
        view.onSync = { [weak self] page, point in
            guard let self, let url = self.url, let doc = self.view.document, let p = doc.page(at: page) else { return }
            let h = Double(p.bounds(for: .mediaBox).height)
            if let (file, line) = Typesetter.sourceAt(pdf: url, page: page + 1, x: Double(point.x), y: h - Double(point.y)) { self.onSource?(file, line) }
        }
        empty.font = Theme.font(13); empty.textColor = .secondaryLabelColor; empty.alignment = .center
        for v in [view, empty] { v.translatesAutoresizingMaskIntoConstraints = false; addSubview(v) }
        NSLayoutConstraint.activate([
            view.leadingAnchor.constraint(equalTo: leadingAnchor), view.trailingAnchor.constraint(equalTo: trailingAnchor),
            view.topAnchor.constraint(equalTo: topAnchor), view.bottomAnchor.constraint(equalTo: bottomAnchor),
            empty.centerXAnchor.constraint(equalTo: centerXAnchor), empty.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
    }
    required init?(coder: NSCoder) { fatalError() }

    /// Show a PDF, staying at the same page when it is the one already shown (typeset again).
    func show(_ pdf: URL) {
        let page = view.currentPage.flatMap { view.document?.index(for: $0) }
        let scale = view.scaleFactor, auto = view.autoScales
        guard let doc = PDFDocument(url: pdf) else { return }
        let same = url == pdf
        url = pdf
        view.document = doc
        empty.isHidden = true
        if same {
            view.autoScales = auto
            if !auto { view.scaleFactor = scale }
            if let n = page, let p = doc.page(at: min(n, doc.pageCount - 1)) { view.go(to: p) }
        }
    }

    /// Show a source line's place in the PDF, highlighted for a moment.
    func reveal(file: URL, line: Int) {
        guard let url, let doc = view.document else { return }
        guard let (index, rect) = Typesetter.pdfAt(pdf: url, file: file, line: line, pageHeight: { Double(doc.page(at: $0)?.bounds(for: .mediaBox).height ?? 792) }),
              let page = doc.page(at: index) else { return }
        let box = rect.insetBy(dx: -4, dy: -3)
        view.go(to: box, on: page)
        let mark = PDFAnnotation(bounds: box, forType: .highlight, withProperties: nil)
        mark.color = NSColor.systemYellow.withAlphaComponent(0.5)
        page.addAnnotation(mark)
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) { page.removeAnnotation(mark) }
    }
}

/// A PDFView that reports ⌘-clicks and double-clicks as (page index, point in page space).
final class PDFSyncView: PDFView {
    var onSync: ((Int, CGPoint) -> Void)?
    override func mouseDown(with e: NSEvent) {
        if e.modifierFlags.contains(.command) || e.clickCount == 2 {
            let p = convert(e.locationInWindow, from: nil)
            if let page = page(for: p, nearest: true), let doc = document {
                onSync?(doc.index(for: page), convert(p, to: page))
                return
            }
        }
        super.mouseDown(with: e)
    }
}
