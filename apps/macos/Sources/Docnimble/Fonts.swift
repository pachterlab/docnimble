import AppKit
import CoreText

/// The fonts a document can be set in: LaTeX's own, the TeX Gyre fonts that come with TeX, every font installed on
/// the Mac, and the fonts Microsoft Office keeps to itself (Aptos, Calibri, Cambria, ...), which Docnimble installs
/// when one is chosen. A font other than LaTeX's own is set with fontspec (`\setmainfont`), so the document typesets
/// with LuaLaTeX.
enum Fonts {
    /// The font families installed for every app.
    static func installed() -> [String] {
        NSFontManager.shared.availableFontFamilies.filter { !$0.hasPrefix(".") && !$0.hasPrefix("#") }.sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
    }

    /// Where Office apps keep their fonts.
    private static var officeFolders: [URL] {
        ["Word", "PowerPoint", "Excel", "Outlook", "OneNote"].map {
            URL(fileURLWithPath: "/Applications/Microsoft \($0).app/Contents/Resources/DFonts")
        }
    }

    private static var officeCache: [String: [URL]]?

    /// Office's fonts by family, with their files (read once; the first call takes a moment).
    static func office() -> [String: [URL]] {
        if let c = officeCache { return c }
        var out: [String: [URL]] = [:]
        var seen = Set<String>()
        for dir in officeFolders {
            for f in (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
            where ["ttf", "otf", "ttc"].contains(f.pathExtension.lowercased()) && seen.insert(f.lastPathComponent).inserted {
                let ds = CTFontManagerCreateFontDescriptorsFromURL(f as CFURL) as? [CTFontDescriptor] ?? []
                for d in ds {
                    if let fam = CTFontDescriptorCopyAttribute(d, kCTFontFamilyNameAttribute) as? String, !fam.hasPrefix(".") {
                        if !(out[fam] ?? []).contains(f) { out[fam, default: []].append(f) }
                    }
                }
            }
        }
        officeCache = out
        return out
    }

    /// The user's Fonts folder, where an Office font is installed (a test run can name another).
    static var userFolder: URL {
        if let t = ProcessInfo.processInfo.environment["DOCNIMBLE_TEST_FONTS_DIR"] { return URL(fileURLWithPath: t) }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Fonts")
    }

    /// Install one of Office's font families for every app (and for LuaLaTeX): its files copied to the Fonts folder.
    /// Returns how many files were copied.
    @discardableResult static func install(_ family: String) throws -> Int {
        let files = office()[family] ?? []
        let dest = userFolder
        try FileManager.default.createDirectory(at: dest, withIntermediateDirectories: true)
        var n = 0
        for f in files {
            let to = dest.appendingPathComponent(f.lastPathComponent)
            if FileManager.default.fileExists(atPath: to.path) { continue }
            try FileManager.default.copyItem(at: f, to: to)
            n += 1
        }
        // LuaLaTeX's font list, so the next typesetting finds it straight away
        if n > 0, let tool = Typesetter.find("luaotfload-tool") {
            DispatchQueue.global(qos: .utility).async { _ = WordFile.run(tool, ["--update"], in: dest) }
        }
        return n
    }

    /// The TeX Gyre fonts (in every TeX installation): their names, and the Mac fonts the page shows them with.
    static let texGyre: [(String, String)] = [
        ("TeX Gyre Termes", "Times"), ("TeX Gyre Pagella", "Palatino"), ("TeX Gyre Heros", "Helvetica"),
        ("TeX Gyre Schola", "Century Schoolbook"), ("TeX Gyre Bonum", "Bookman Old Style"), ("TeX Gyre Adventor", "Avenir"),
    ]

    private static let setMain = #"(?m)^[ \t]*\\setmainfont[ \t]*(\[[^\]]*\])?[ \t]*\{([^}]*)\}([ \t]*\[[^\]]*\])?[^\n]*\n?"#

    /// The family the document's main font is set to with fontspec, nil when it is LaTeX's own.
    static func main(of tex: String) -> String? {
        guard let r = tex.range(of: setMain, options: .regularExpression) else { return nil }
        let line = String(tex[r])
        guard let a = line.range(of: #"\{[^}]*\}"#, options: .regularExpression) else { return nil }
        return String(line[a].dropFirst().dropLast()).trimmingCharacters(in: .whitespaces)
    }

    /// The main file with its font set to `family` ("" for LaTeX's own): \setmainfont changed, added before
    /// \begin{document} (with fontspec), or taken out (with fontspec, when nothing else uses it).
    static func setting(_ tex: String, to family: String) -> String {
        let b = (tex as NSString).range(of: "\\begin{document}").location
        guard b != NSNotFound else { return tex }
        var pre = (tex as NSString).substring(to: b)
        let rest = (tex as NSString).substring(from: b)
        let fontspec = #"(?m)^[ \t]*\\usepackage[ \t]*(\[[^\]]*\])?[ \t]*\{fontspec\}[^\n]*\n?"#
        if family.isEmpty {
            pre = pre.replacingOccurrences(of: setMain, with: "", options: .regularExpression)
            if pre.range(of: #"\\(setsansfont|setmonofont|newfontfamily|fontspec|setmathfont|defaultfontfeatures)\b"#, options: .regularExpression) == nil {
                pre = pre.replacingOccurrences(of: fontspec, with: "", options: .regularExpression)
            }
            return pre + rest
        }
        let line = "\\setmainfont{\(family)}"
        if let r = pre.range(of: setMain, options: .regularExpression) {
            pre.replaceSubrange(r, with: line + "\n")
        } else {
            // after the last line of the preamble, keeping the blank lines before \begin{document}
            let add = (pre.range(of: fontspec, options: .regularExpression) == nil ? "\\usepackage{fontspec}\n" : "") + line
            let body = pre.replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression)
            let tail = String(pre.dropFirst(body.count))
            pre = body + "\n" + add + (tail.isEmpty ? "\n" : tail)
        }
        return pre + rest
    }

    /// The font Word should use for a document set in `family`.
    static func forWord(_ family: String?) -> String? {
        guard let f = family, !f.isEmpty else { return nil }
        return ["TeX Gyre Termes": "Times New Roman", "TeX Gyre Pagella": "Palatino Linotype", "TeX Gyre Heros": "Arial",
                "TeX Gyre Schola": "Century Schoolbook", "TeX Gyre Bonum": "Bookman Old Style", "TeX Gyre Adventor": "Century Gothic"][f] ?? f
    }
}
