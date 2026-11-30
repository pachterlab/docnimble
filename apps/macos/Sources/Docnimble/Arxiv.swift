import Foundation

/// A clean upload for arXiv (or a journal): the document in one .tex file (its \input files brought in, comments
/// taken out, suggestions shown as accepted), the .bbl, the pictures it uses and nothing else, checked for what
/// arXiv rejects, typeset once to be sure it builds, and zipped.
enum ArxivExport {
    struct Report {
        var zip: URL?
        var files: [String] = []
        var bytes = 0
        var errors: [String] = []
        var warnings: [String] = []
        var builds = false
    }

    /// Make the upload of a project (saved, and typeset so its .bbl is current) as `<main>-arxiv.zip` in its folder.
    static func make(_ project: Project) -> Report {
        var report = Report()
        let fm = FileManager.default
        let root = project.root
        let base = (project.main as NSString).deletingPathExtension
        let out = fm.temporaryDirectory.appendingPathComponent("Docnimble-arxiv-" + UUID().uuidString)
        try? fm.createDirectory(at: out, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: out) }
        guard let text = Project.read(project.mainURL) else { report.errors.append("Couldn't read \(project.main)."); return report }

        // one file: \input and \include brought in, comments out
        var inlined: Set<String> = []
        var tex = flatten(text, dir: project.mainURL.deletingLastPathComponent(), root: root, seen: &inlined, report: &report)
        tex = stripComments(tex)
        // tracked changes typeset as accepted, and no list of changes
        if tex.range(of: #"\\usepackage(\[[^\]]*\])?\{changes\}"#, options: .regularExpression) != nil {
            if tex.range(of: #"\\(added|deleted|replaced|highlight|comment)\b"#, options: .regularExpression) != nil {
                report.warnings.append("The document has suggestions or comments. The upload typesets them as accepted (the changes package's final option); accept or reject them first to be sure.")
            }
            tex = tex.replacingOccurrences(of: #"\\usepackage(\[[^\]]*\])?\{changes\}"#, with: "\\\\usepackage[final]{changes}", options: .regularExpression)
            tex = tex.replacingOccurrences(of: #"\\listofchanges(\[[^\]]*\])?"#, with: "", options: .regularExpression)
        }
        if tex.contains("\\today") { report.warnings.append("\\today becomes the day arXiv typesets the paper. Write the date out if it matters.") }

        // the bibliography: the .bbl latexmk made
        let usesBib = tex.range(of: #"\\(bibliography|printbibliography|addbibresource)\b"#, options: .regularExpression) != nil
        let bbl = project.mainURL.deletingPathExtension().appendingPathExtension("bbl")
        if usesBib {
            if fm.fileExists(atPath: bbl.path) {
                try? fm.copyItem(at: bbl, to: out.appendingPathComponent(base.replacingOccurrences(of: "/", with: "-") + ".bbl"))
                report.files.append(bbl.lastPathComponent)
                if tex.contains("\\addbibresource") || tex.contains("{biblatex}") {
                    report.warnings.append("biblatex: arXiv reads the .bbl only if it was made by the same biblatex version as theirs. If arXiv says the .bbl is the wrong version, switch to BibTeX (natbib) or ask arXiv which version they run.")
                }
            } else {
                report.errors.append("There is no \(bbl.lastPathComponent): typeset the document first (⌘T), so the references are made.")
            }
        }

        // the pictures, at the paths the document gives
        var dirs = [""]
        if let r = tex.range(of: #"\\graphicspath\{((\{[^}]*\})+)\}"#, options: .regularExpression) {
            let s = String(tex[r])
            dirs += s.components(separatedBy: "{").map { $0.replacingOccurrences(of: "}", with: "") }.filter { !$0.isEmpty && !$0.hasPrefix("\\") }
        }
        var eps = false, raster = false
        let graphics = try! NSRegularExpression(pattern: #"\\includegraphics\s*(\[[^\]]*\])?\s*\{([^}]+)\}"#)
        for m in graphics.matches(in: tex, range: NSRange(tex.startIndex..., in: tex)) {
            guard let r = Range(m.range(at: 2), in: tex) else { continue }
            let name = String(tex[r]).trimmingCharacters(in: .whitespaces)
            var found: (URL, String)?
            for d in dirs {
                for ext in ["", ".pdf", ".png", ".jpg", ".jpeg", ".eps"] {
                    let rel = d + name + ext
                    let u = root.appendingPathComponent(rel)
                    var isDir: ObjCBool = false
                    if fm.fileExists(atPath: u.path, isDirectory: &isDir), !isDir.boolValue { found = (u, rel); break }
                }
                if found != nil { break }
            }
            guard let (u, rel) = found else { report.errors.append("The picture \(name) isn't in the project."); continue }
            if rel.contains(" ") { report.errors.append("arXiv doesn't take file names with spaces: \(rel).") }
            if rel.range(of: #"[^A-Za-z0-9._/+-]"#, options: .regularExpression) != nil { report.warnings.append("Use plain letters and digits in \(rel); arXiv may not read it.") }
            if u.pathExtension.lowercased() == "eps" { eps = true } else { raster = true }
            copy(u, to: out.appendingPathComponent(rel), name: rel, report: &report)
        }
        if eps && raster { report.errors.append("The document mixes .eps pictures with .pdf/.png/.jpg ones. arXiv typesets with pdflatex, which can't read .eps: convert them to .pdf.") }

        // style and class files of the project's own
        for f in project.files where ["sty", "cls", "bst", "bbx", "cbx", "clo", "def"].contains((f as NSString).pathExtension.lowercased()) && !f.contains("/") {
            copy(root.appendingPathComponent(f), to: out.appendingPathComponent(f), name: f, report: &report)
        }

        let mainName = (base as NSString).lastPathComponent + ".tex"
        do { try tex.write(to: out.appendingPathComponent(mainName), atomically: true, encoding: .utf8) }
        catch { report.errors.append("Couldn't write the upload: \(error.localizedDescription)"); return report }
        report.files.insert(mainName, at: 0)
        if tex.range(of: #"\\usepackage(\[[^\]]*\])?\{[^}]*(fontspec|unicode-math)"#, options: .regularExpression) != nil {
            report.warnings.append("fontspec/unicode-math need XeLaTeX or LuaLaTeX. arXiv uses pdflatex unless you choose otherwise when you submit.")
        }

        // typeset it once, in its folder, the way arXiv would
        if let latexmk = Typesetter.find("latexmk") {
            let check = fm.temporaryDirectory.appendingPathComponent("Docnimble-arxiv-check-" + UUID().uuidString)
            try? fm.copyItem(at: out, to: check)
            defer { try? fm.removeItem(at: check) }
            let p = Process()
            p.executableURL = URL(fileURLWithPath: latexmk)
            p.arguments = ["-pdf", "-interaction=nonstopmode", "-bibtex-", mainName]
            p.currentDirectoryURL = check
            var env = ProcessInfo.processInfo.environment
            env["PATH"] = ["/Library/TeX/texbin", "/opt/homebrew/bin", "/usr/local/bin", env["PATH"] ?? "/usr/bin:/bin"].joined(separator: ":")
            env["TEXINPUTS"] = ".:"       // nothing from the project's folder: only what is in the upload
            p.environment = env
            p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice; p.standardInput = FileHandle.nullDevice
            if (try? p.run()) != nil {
                p.waitUntilExit()
                let pdf = check.appendingPathComponent((mainName as NSString).deletingPathExtension + ".pdf")
                report.builds = p.terminationStatus == 0 && fm.fileExists(atPath: pdf.path)
                let log = Project.read(check.appendingPathComponent((mainName as NSString).deletingPathExtension + ".log")) ?? ""
                if !report.builds {
                    let first = log.components(separatedBy: "\n").first { $0.hasPrefix("! ") }
                    report.errors.append("The upload doesn't typeset on its own" + (first.map { ": " + $0.dropFirst(2) } ?? "") + ".")
                } else if log.contains("There were undefined references") || log.contains("Citation") && log.contains("undefined") {
                    report.warnings.append("Some references or citations are undefined in the upload.")
                }
            }
        }

        report.bytes = report.files.reduce(0) { n, f in n + ((try? fm.attributesOfItem(atPath: out.appendingPathComponent(f).path)[.size] as? Int) ?? 0) ?? 0 }
        if report.bytes > 50_000_000 { report.warnings.append("The upload is \(report.bytes / 1_000_000) MB; arXiv takes 50 MB at most. Make the pictures smaller.") }

        let zip = root.appendingPathComponent((base as NSString).lastPathComponent + "-arxiv.zip")
        try? fm.removeItem(at: zip)
        let (status, msg) = WordFile.run("/usr/bin/zip", ["-X", "-r", "-q", zip.path, "."], in: out)
        if status == 0 { report.zip = zip } else { report.errors.append("Couldn't make the zip: \(msg)") }
        return report
    }

    private static func copy(_ from: URL, to: URL, name: String, report: inout Report) {
        let fm = FileManager.default
        if report.files.contains(name) { return }
        try? fm.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? fm.removeItem(at: to)
        do { try fm.copyItem(at: from, to: to); report.files.append(name) }
        catch { report.errors.append("Couldn't copy \(name): \(error.localizedDescription)") }
    }

    /// \input{x} and \include{x} (outside comments) replaced by the files' text, through any depth.
    static func flatten(_ text: String, dir: URL, root: URL, seen: inout Set<String>, report: inout Report) -> String {
        let re = try! NSRegularExpression(pattern: #"(?m)^([^%\n]*?)\\(input|include|subfile)\s*\{([^}]+)\}"#)
        var out = "", last = text.startIndex
        for m in re.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let all = Range(m.range, in: text), let lead = Range(m.range(at: 1), in: text),
                  let kind = Range(m.range(at: 2), in: text), let name = Range(m.range(at: 3), in: text) else { continue }
            // an escaped \% is fine; an unescaped % before the command makes it a comment
            let before = String(text[lead])
            if before.replacingOccurrences(of: "\\%", with: "").contains("%") { continue }
            let n = String(text[name]).trimmingCharacters(in: .whitespaces)
            var file: URL?
            for d in [dir, root] {
                for cand in [n, n + ".tex"] {
                    let u = d.appendingPathComponent(cand)
                    if FileManager.default.fileExists(atPath: u.path), !u.hasDirectoryPath, u.pathExtension != "" { file = u; break }
                }
                if file != nil { break }
            }
            guard let file, let body = Project.read(file) else {
                report.errors.append("\(text[kind] == "include" ? "\\include" : "\\input"){\(n)} isn't in the project.")
                continue
            }
            let key = file.standardizedFileURL.path
            if seen.contains(key) { continue }
            seen.insert(key)
            // a chapter's own "% !TEX root" and the like go with its comments
            let inner = flatten(body, dir: root, root: root, seen: &seen, report: &report)
            out += text[last..<all.lowerBound] + before
            out += text[kind] == "include" ? "\\clearpage\n" + inner + "\n\\clearpage\n" : inner + "\n"
            last = all.upperBound
            seen.remove(key)
        }
        return out + text[last...]
    }

    /// Comments out of the LaTeX: the text after an unescaped %, keeping the % (so lines still join as they did),
    /// and lines that were only a comment. Verbatim environments are left as written.
    static func stripComments(_ text: String) -> String {
        var out: [String] = []
        var verbatim = false
        for line in text.components(separatedBy: "\n") {
            if line.range(of: #"\\begin\{(verbatim\*?|lstlisting|minted|Verbatim|comment)\}"#, options: .regularExpression) != nil { verbatim = true }
            if verbatim {
                out.append(line)
                if line.range(of: #"\\end\{(verbatim\*?|lstlisting|minted|Verbatim|comment)\}"#, options: .regularExpression) != nil { verbatim = false }
                continue
            }
            var cut: String.Index?
            var i = line.startIndex
            var backslashes = 0
            while i < line.endIndex {
                let c = line[i]
                if c == "%" && backslashes % 2 == 0 { cut = i; break }
                backslashes = c == "\\" ? backslashes + 1 : 0
                i = line.index(after: i)
            }
            guard let cut else { out.append(line); continue }
            let kept = String(line[..<cut])
            if kept.trimmingCharacters(in: .whitespaces).isEmpty { continue }
            out.append(kept + "%")
        }
        return out.joined(separator: "\n")
    }
}
