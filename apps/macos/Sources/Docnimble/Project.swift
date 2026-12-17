import Foundation

/// A LaTeX project: the folder of its main file, the main file, and the text of its .tex and .bib files as
/// edited here (`Buffer`), against what is on disk.
final class Project {
    /// One file's text here and on disk.
    final class Buffer {
        var text: String
        var disk: String
        var date: Date?
        init(_ text: String, date: Date?) { self.text = text; disk = text; self.date = date }
        var dirty: Bool { text != disk }
    }

    let root: URL
    /// The main file's path in the project ("main.tex"): the file with \begin{document}.
    let main: String
    private(set) var buffers: [String: Buffer] = [:]
    /// Every file of the project (relative paths, sorted), for the sidebar.
    private(set) var files: [String] = []

    static let textTypes: Set<String> = ["tex", "bib", "sty", "cls", "bst", "txt", "md", "bbx", "cbx", "def", "ltx", "dtx"]
    static let skipped: Set<String> = ["aux", "log", "fls", "fdb_latexmk", "synctex.gz", "out", "toc", "lof", "lot", "bbl", "blg",
                                       "nav", "snm", "vrb", "bcf", "run.xml", "xdv", "dvi", "idx", "ind", "ilg", "glo", "gls", "glg", "loc", "soc"]

    init(root: URL, main: String) {
        self.root = root.standardizedFileURL
        self.main = main
        rescan()
    }

    /// The project a .tex file belongs to: its folder and main file. A file without \begin{document} (a chapter)
    /// belongs to the document that \inputs it, found by "% !TEX root = ..." or in its folder and the one above.
    static func containing(_ file: URL) -> (root: URL, main: String, current: String) {
        let dir = file.deletingLastPathComponent()
        guard let text = read(file) else { return (dir, file.lastPathComponent, file.lastPathComponent) }
        if text.contains("\\begin{document}") { return (dir, file.lastPathComponent, file.lastPathComponent) }
        if let m = text.range(of: #"(?m)^\s*%\s*!TEX\s+root\s*=\s*(.+)$"#, options: .regularExpression) {
            let line = String(text[m])
            let path = line.split(separator: "=", maxSplits: 1).last.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
            let mainURL = URL(fileURLWithPath: path, relativeTo: dir).standardizedFileURL
            if FileManager.default.fileExists(atPath: mainURL.path) {
                let r = mainURL.deletingLastPathComponent()
                return (r, mainURL.lastPathComponent, relative(file, to: r))
            }
        }
        let name = file.deletingPathExtension().lastPathComponent
        for d in [dir, dir.deletingLastPathComponent()] {
            let texs = ((try? FileManager.default.contentsOfDirectory(atPath: d.path)) ?? []).filter { $0.hasSuffix(".tex") }.sorted()
            for t in texs {
                let u = d.appendingPathComponent(t)
                guard u.standardizedFileURL != file.standardizedFileURL, let s = read(u), s.contains("\\begin{document}"),
                      s.range(of: #"\\(input|include|subfile)\s*\{[^}]*"# + NSRegularExpression.escapedPattern(for: name), options: .regularExpression) != nil
                else { continue }
                return (d, t, relative(file, to: d))
            }
        }
        return (dir, file.lastPathComponent, file.lastPathComponent)
    }

    static func relative(_ file: URL, to root: URL) -> String {
        let f = file.standardizedFileURL.resolvingSymlinksInPath().path, r = root.standardizedFileURL.resolvingSymlinksInPath().path
        return f.hasPrefix(r + "/") ? String(f.dropFirst(r.count + 1)) : file.lastPathComponent
    }

    static func read(_ u: URL) -> String? {
        guard let d = try? Data(contentsOf: u) else { return nil }
        return String(data: d, encoding: .utf8) ?? String(data: d, encoding: .isoLatin1)
    }

    static func modified(_ u: URL) -> Date? {
        (try? FileManager.default.attributesOfItem(atPath: u.path))?[.modificationDate] as? Date
    }

    func url(_ path: String) -> URL { root.appendingPathComponent(path) }
    var mainURL: URL { url(main) }

    /// List the project's files again, and read the .tex and .bib files not read yet. Returns the new ones.
    @discardableResult func rescan() -> [String] {
        var found: [String] = []
        let fm = FileManager.default
        if let e = fm.enumerator(at: root, includingPropertiesForKeys: [.isDirectoryKey], options: [.skipsHiddenFiles, .skipsPackageDescendants]) {
            for case let u as URL in e {
                let rel = Self.relative(u, to: root)
                if rel.split(separator: "/").count > 4 || found.count > 2000 { e.skipDescendants(); continue }
                let isDir = (try? u.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
                if isDir {
                    if ["node_modules", "build", "out", "_minted", ".git"].contains(u.lastPathComponent) { e.skipDescendants() }
                    continue
                }
                let ext = u.pathExtension.lowercased()
                if Self.skipped.contains(ext) || u.lastPathComponent.hasSuffix(".synctex.gz") || u.lastPathComponent.hasSuffix(".run.xml") { continue }
                if u.lastPathComponent == (main as NSString).deletingPathExtension + ".pdf" { continue }
                found.append(rel)
            }
        }
        files = found.sorted { a, b in
            let da = a.contains("/"), db = b.contains("/")
            return a == main || (b != main && (da == db ? a.localizedStandardCompare(b) == .orderedAscending : !da))
        }
        var added: [String] = []
        for f in files where ["tex", "bib"].contains((f as NSString).pathExtension.lowercased()) && buffers[f] == nil {
            if let t = Self.read(url(f)) { buffers[f] = Buffer(t, date: Self.modified(url(f))); added.append(f) }
        }
        if buffers[main] == nil, let t = Self.read(mainURL) { buffers[main] = Buffer(t, date: Self.modified(mainURL)) }
        return added
    }

    /// The buffer of a text file, read when first asked for.
    func buffer(_ path: String) -> Buffer? {
        if let b = buffers[path] { return b }
        guard Self.textTypes.contains((path as NSString).pathExtension.lowercased()), let t = Self.read(url(path)) else { return nil }
        let b = Buffer(t, date: Self.modified(url(path)))
        buffers[path] = b
        return b
    }

    var dirty: [String] { buffers.filter { $0.value.dirty }.map(\.key).sorted() }
    var isDirty: Bool { buffers.values.contains { $0.dirty } }

    /// The .tex files other than the main one, and the .bib files: what the page needs to draw the document.
    var texFiles: [String: String] { buffers.filter { $0.key.hasSuffix(".tex") && $0.key != main }.mapValues(\.text) }
    var bibFiles: [String: String] { buffers.filter { $0.key.hasSuffix(".bib") }.mapValues(\.text) }

    /// The project's own class and style files (.cls, .sty) by name ("zHenriquesLab-StyleBioRxiv"): the page reads
    /// them for the look of the PDF (format.js). The one nearest the top of the folder wins.
    var styleFiles: [String: String] {
        var out: [String: String] = [:]
        let found = files.filter { ["cls", "sty"].contains(($0 as NSString).pathExtension.lowercased()) }
            .sorted { $0.split(separator: "/").count < $1.split(separator: "/").count }
        for f in found {
            let name = ((f as NSString).lastPathComponent as NSString).deletingPathExtension
            if out[name] == nil, let b = buffer(f) { out[name] = b.text }
        }
        return out
    }

    /// The .aux files of the documents the main file's preamble names with xr's \externaldocument{supplemental},
    /// by name: the page numbers its references to them from these, as the PDF does.
    var externalAux: [String: String] {
        guard let text = buffers[main]?.text else { return [:] }
        var out: [String: String] = [:]
        let re = try! NSRegularExpression(pattern: #"\\externaldocument\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}"#)
        let ns = text as NSString
        for m in re.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            let name = ns.substring(with: m.range(at: 1)).trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ".tex", with: "")
            if let t = Self.read(url(name + ".aux")) { out[name] = t }
        }
        return out
    }

    /// Put text in a file's buffer (a new file's too: it is written on the next save).
    func set(_ path: String, text: String) {
        if let b = buffers[path] { b.text = text; return }
        let b = Buffer("", date: nil)
        b.text = text
        buffers[path] = b
    }

    /// Write the edited files. Returns the paths that couldn't be written, with why.
    func save() -> [(String, String)] {
        var failed: [(String, String)] = []
        for p in dirty {
            guard let b = buffers[p] else { continue }
            do {
                try FileManager.default.createDirectory(at: url(p).deletingLastPathComponent(), withIntermediateDirectories: true)
                try b.text.write(to: url(p), atomically: true, encoding: .utf8)
                b.disk = b.text
                b.date = Self.modified(url(p))
            } catch { failed.append((p, error.localizedDescription)) }
        }
        return failed
    }

    func revert() {
        for (p, b) in buffers {
            if let t = Self.read(url(p)) { b.text = t; b.disk = t; b.date = Self.modified(url(p)) }
        }
    }

    /// Files changed on disk since read or written here: [path: new text].
    func changedOnDisk() -> [String: String] {
        var out: [String: String] = [:]
        for (p, b) in buffers {
            guard let d = Self.modified(url(p)), d != b.date else { continue }
            b.date = d
            if let t = Self.read(url(p)), t != b.disk { out[p] = t }
        }
        return out
    }

    /// Add a file (a picture dropped on the page) to the project: `dir/name`, numbered when the name is taken.
    func add(data: Data, name: String, in dir: String) throws -> String {
        let folder = url(dir)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let clean = name.replacingOccurrences(of: #"[^A-Za-z0-9._-]+"#, with: "-", options: .regularExpression)
        let base = (clean as NSString).deletingPathExtension, ext = (clean as NSString).pathExtension.isEmpty ? "png" : (clean as NSString).pathExtension
        var n = 1, candidate = base + "." + ext
        while FileManager.default.fileExists(atPath: folder.appendingPathComponent(candidate).path) { n += 1; candidate = "\(base)-\(n).\(ext)" }
        try data.write(to: folder.appendingPathComponent(candidate))
        rescan()
        return dir + "/" + candidate
    }
}
