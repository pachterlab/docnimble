import Foundation

/// The page's layout as TeX itself reports it for a document's preamble: the paper, the text's place and size, the
/// running head and foot, the columns, the size and leading of the text, the float parameters, the fonts. A page of
/// nothing is typeset (draft mode, a second or so) with the preamble and a probe that writes these to the log; the
/// page (format.js applyMeasured) then sets the document the way the PDF is set. Asked again only when the preamble
/// or the project's class and style files change.
final class TeXLayout {
    static let shared = TeXLayout()
    private var cache: [Int: [String: String]] = [:]
    private var running: [Int: [([String: String]) -> Void]] = [:]

    private func key(_ project: Project) -> (Int, String)? {
        guard let text = project.buffers[project.main]?.text, let end = text.range(of: "\\begin{document}") else { return nil }
        let pre = String(text[..<end.lowerBound])
        var h = Hasher()
        h.combine(pre)
        for (name, body) in project.styleFiles.sorted(by: { $0.key < $1.key }) { h.combine(name); h.combine(body) }
        return (h.finalize(), pre)
    }

    /// What TeX reported for the project's preamble as it is now, when it has.
    func cached(_ project: Project) -> [String: String]? {
        guard let (k, _) = key(project), let m = cache[k], !m.isEmpty else { return nil }
        return m
    }

    /// Ask TeX, once for each preamble: `done` gets what it reports, on the main queue. Not called when TeX isn't
    /// installed or the preamble doesn't typeset.
    func measure(_ project: Project, done: @escaping ([String: String]) -> Void) {
        guard let (k, pre) = key(project) else { return }
        if let m = cache[k] { if !m.isEmpty { done(m) }; return }
        if running[k] != nil { running[k]!.append(done); return }
        // fontspec and unicode-math need a Unicode engine, as when the document is typeset
        let unicode = pre.range(of: #"\\usepackage(\[[^\]]*\])?\{[^}]*(fontspec|unicode-math)"#, options: .regularExpression) != nil
        guard let tex = Typesetter.find(unicode ? "lualatex" : "pdflatex") else { cache[k] = [:]; return }
        running[k] = [done]
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("docnimble-layout-" + UUID().uuidString)
        let file = dir.appendingPathComponent("dnlayout.tex")
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try (pre + "\\begin{document}\n" + Self.probe + "\n\\end{document}\n").write(to: file, atomically: true, encoding: .utf8)
        } catch { finish(k, [:], dir); return }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: tex)
        p.arguments = ["-interaction=batchmode", "-draftmode", "-no-shell-escape", "-output-directory=" + dir.path, "-jobname=dnlayout", file.path]
        // in the project's folder, where its class, style files and \input files are
        p.currentDirectoryURL = project.root
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = ([(tex as NSString).deletingLastPathComponent, "/Library/TeX/texbin"]
            + (env["PATH"] ?? "/usr/bin:/bin").split(separator: ":").map(String.init)).joined(separator: ":")
        env["max_print_line"] = "10000"
        p.environment = env
        p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice; p.standardInput = FileHandle.nullDevice
        p.terminationHandler = { [weak self] _ in
            let log = Project.read(dir.appendingPathComponent("dnlayout.log")) ?? ""
            var m: [String: String] = [:]
            for line in log.split(separator: "\n") where line.hasPrefix("DNLAYOUT ") {
                let kv = line.dropFirst(9).split(separator: "=", maxSplits: 1).map { String($0).trimmingCharacters(in: .whitespaces) }
                if kv.count == 2 { m[kv[0]] = kv[1] }
            }
            DispatchQueue.main.async { self?.finish(k, m["textheight"] != nil ? m : [:], dir) }
        }
        do { try p.run() } catch { finish(k, [:], dir); return }
        // a preamble that waits for input or doesn't end: given up on
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { if p.isRunning { p.terminate() } }
    }

    private func finish(_ k: Int, _ m: [String: String], _ dir: URL) {
        try? FileManager.default.removeItem(at: dir)
        cache[k] = m
        let waiting = running.removeValue(forKey: k) ?? []
        if !m.isEmpty { for w in waiting { w(m) } }
    }

    /// Typeset after \begin{document}: each length, count and setting as "DNLAYOUT name=value" in the log.
    static let probe = #"""
\makeatletter
\def\dn@put#1#2{\immediate\write16{DNLAYOUT #1=#2}}
\def\dn@len#1#2{\begingroup\dimen@=#2\relax\dn@put{#1}{\strip@pt\dimen@}\endgroup}
\def\dn@glue#1#2{\begingroup\skip@=#2\relax\dimen@=\skip@\dn@put{#1}{\strip@pt\dimen@}\endgroup}
\ifdefined\pdfpagewidth\dn@len{pagewidth}{\pdfpagewidth}\dn@len{pageheight}{\pdfpageheight}%
\else\ifdefined\pagewidth\dn@len{pagewidth}{\pagewidth}\dn@len{pageheight}{\pageheight}\fi\fi
\dn@len{paperwidth}{\paperwidth}\dn@len{paperheight}{\paperheight}%
\dn@len{textwidth}{\textwidth}\dn@len{textheight}{\textheight}%
\dn@len{oddsidemargin}{\oddsidemargin}\dn@len{evensidemargin}{\evensidemargin}\dn@len{topmargin}{\topmargin}%
\dn@len{headheight}{\headheight}\dn@len{headsep}{\headsep}\dn@len{footskip}{\footskip}%
\dn@len{hoffset}{\hoffset}\dn@len{voffset}{\voffset}%
\dn@len{columnsep}{\columnsep}\dn@len{parindent}{\parindent}\dn@glue{parskip}{\parskip}%
\begingroup\normalsize\selectfont\dn@put{size}{\f@size}\dn@len{baselineskip}{\baselineskip}\endgroup
\dn@put{twocolumn}{\if@twocolumn1\else0\fi}\dn@put{twoside}{\if@twoside1\else0\fi}%
\dn@put{flushbottom}{\ifx\@textbottom\relax1\else0\fi}%
\dn@put{float.top}{\topfraction}\dn@put{float.bottom}{\bottomfraction}\dn@put{float.text}{\textfraction}%
\dn@put{float.page}{\floatpagefraction}\dn@put{float.dbltop}{\dbltopfraction}\dn@put{float.dblpage}{\dblfloatpagefraction}%
\dn@put{float.topnumber}{\the\c@topnumber}\dn@put{float.bottomnumber}{\the\c@bottomnumber}%
\dn@put{float.totalnumber}{\the\c@totalnumber}\dn@put{float.dbltopnumber}{\the\c@dbltopnumber}%
\dn@glue{float.floatsep}{\floatsep}\dn@glue{float.textfloatsep}{\textfloatsep}\dn@glue{float.intextsep}{\intextsep}%
\dn@glue{float.dblfloatsep}{\dblfloatsep}\dn@glue{float.dbltextfloatsep}{\dbltextfloatsep}%
\dn@glue{float.fpsep}{\@fpsep}\dn@glue{float.dblfpsep}{\@dblfpsep}%
\dn@put{rm}{\rmdefault}\dn@put{sf}{\sfdefault}\dn@put{tt}{\ttdefault}\dn@put{family}{\familydefault}%
\ifdefined\Hv@scale\dn@put{sfscale}{\Hv@scale}\fi
\makeatother
"""#
}
