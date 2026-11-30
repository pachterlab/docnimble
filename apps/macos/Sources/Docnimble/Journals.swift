import Foundation

/// Templates for journals and preprints. Each one is the journal's own class where TeX Live has it (elsarticle,
/// IEEEtran, revtex, acmart, amsart), else the article class set up the way the journal asks for a first
/// submission. Their places ({{TITLE}}, {{BODY}}, ...) take a new document's starting text, or an existing
/// document's own (Switch Template).
struct Journal {
    let name: String
    let summary: String
    let slug: String
    /// The main file, with {{TITLE}} {{AUTHOR}} {{ABSTRACT}} {{BODY}} {{PACKAGES}} {{BIBLIOGRAPHY}} in it.
    let text: String
    /// The bibliography style, and the packages the template loads itself (an old document's own copies of them
    /// are left out).
    let bst: String
    let loads: Set<String>

    static let sampleBody = """
    \\section{Introduction}

    Start writing here, on the page or in the source. Cite with the toolbar's [1] button~\\cite{knuth84}.

    \\section{Results}

    \\section{Discussion}
    """

    func fill(title: String, author: String, abstract: String, body: String, packages: String, bibliography: String) -> String {
        text.replacingOccurrences(of: "{{TITLE}}", with: title).replacingOccurrences(of: "{{AUTHOR}}", with: author)
            .replacingOccurrences(of: "{{ABSTRACT}}", with: abstract).replacingOccurrences(of: "{{PACKAGES}}", with: packages)
            .replacingOccurrences(of: "{{BIBLIOGRAPHY}}", with: bibliography).replacingOccurrences(of: "{{BODY}}", with: body)
            .replacingOccurrences(of: "\n\n\n+", with: "\n\n", options: .regularExpression)
    }

    /// A new document from this template.
    var template: Template {
        let main = fill(title: "Untitled", author: "Your Name", abstract: "What the paper is about, in a few sentences.",
                        body: Self.sampleBody, packages: "", bibliography: "\\bibliographystyle{\(bst)}\n\\bibliography{refs}")
        return Template(name: name, summary: summary, files: [("main.tex", main), ("refs.bib", Template.sampleBib)])
    }

    static let all: [Journal] = [pnas, nature, cell, biorxiv, elsevier, ieee, aps, acm, amsart]

    static let common: Set<String> = ["amsmath", "amssymb", "graphicx", "hyperref", "natbib", "lineno", "setspace", "geometry", "authblk"]

    static let pnas = Journal(name: "PNAS", summary: "PNAS's format-neutral first submission: single column, double spaced, line numbers, a Significance statement.",
        slug: "pnas", text: """
    \\documentclass[11pt]{article}
    \\usepackage[margin=1in]{geometry}
    \\usepackage{amsmath,amssymb}
    \\usepackage{graphicx}
    \\usepackage[numbers,sort&compress]{natbib}
    \\usepackage{lineno}
    \\usepackage{setspace}
    \\usepackage{hyperref}
    {{PACKAGES}}

    \\title{{{TITLE}}}
    \\author{{{AUTHOR}}}
    \\date{}

    \\begin{document}
    \\maketitle
    \\linenumbers
    \\doublespacing

    \\begin{abstract}
    {{ABSTRACT}}
    \\end{abstract}

    \\paragraph{Significance Statement.} In 120 words or fewer, for a scientist in any field: why this work matters.

    {{BODY}}

    {{BIBLIOGRAPHY}}

    \\end{document}

    """, bst: "unsrtnat", loads: common)

    static let nature = Journal(name: "Nature", summary: "Nature's first submission: an unreferenced summary paragraph, main text, Methods, and the end matter.",
        slug: "nature", text: """
    \\documentclass[12pt]{article}
    \\usepackage[margin=1in]{geometry}
    \\usepackage{amsmath,amssymb}
    \\usepackage{graphicx}
    \\usepackage[super,sort&compress]{natbib}
    \\usepackage{lineno}
    \\usepackage{setspace}
    \\usepackage{hyperref}
    {{PACKAGES}}

    \\title{{{TITLE}}}
    \\author{{{AUTHOR}}}
    \\date{}

    \\begin{document}
    \\maketitle
    \\linenumbers
    \\doublespacing

    \\begin{abstract}
    {{ABSTRACT}}
    \\end{abstract}

    {{BODY}}

    \\section*{Methods}

    {{BIBLIOGRAPHY}}

    \\section*{Acknowledgements}

    \\section*{Author contributions}

    \\section*{Competing interests}
    The authors declare no competing interests.

    \\end{document}

    """, bst: "naturemag", loads: common)

    static let cell = Journal(name: "Cell Press", summary: "Cell's sections: Summary, Introduction, Results, Discussion, STAR★Methods; author–year references.",
        slug: "cell", text: """
    \\documentclass[12pt]{article}
    \\usepackage[margin=1in]{geometry}
    \\usepackage{amsmath,amssymb}
    \\usepackage{graphicx}
    \\usepackage[round]{natbib}
    \\usepackage{lineno}
    \\usepackage{setspace}
    \\usepackage{hyperref}
    {{PACKAGES}}

    \\title{{{TITLE}}}
    \\author{{{AUTHOR}}}
    \\date{}

    \\begin{document}
    \\maketitle
    \\linenumbers
    \\doublespacing

    \\section*{Summary}
    {{ABSTRACT}}

    {{BODY}}

    \\section*{STAR$\\star$Methods}

    {{BIBLIOGRAPHY}}

    \\end{document}

    """, bst: "plainnat", loads: common)

    static let biorxiv = Journal(name: "bioRxiv preprint", summary: "A preprint: authors with affiliations, abstract, sections, numbered references.",
        slug: "biorxiv", text: """
    \\documentclass[11pt]{article}
    \\usepackage[margin=1in]{geometry}
    \\usepackage{amsmath,amssymb}
    \\usepackage{graphicx}
    \\usepackage[numbers,sort&compress]{natbib}
    \\usepackage{authblk}
    \\usepackage{hyperref}
    {{PACKAGES}}

    \\title{{{TITLE}}}
    \\author{{{AUTHOR}}}
    \\date{\\today}

    \\begin{document}
    \\maketitle

    \\begin{abstract}
    {{ABSTRACT}}
    \\end{abstract}

    {{BODY}}

    {{BIBLIOGRAPHY}}

    \\end{document}

    """, bst: "unsrtnat", loads: common)

    static let elsevier = Journal(name: "Elsevier journal", summary: "Elsevier's elsarticle class: front matter with affiliations and keywords, numbered references.",
        slug: "elsevier", text: """
    \\documentclass[preprint,12pt]{elsarticle}
    \\usepackage{amsmath,amssymb}
    \\usepackage{graphicx}
    \\usepackage{lineno}
    \\usepackage{hyperref}
    {{PACKAGES}}

    \\journal{Journal Name}

    \\begin{document}

    \\begin{frontmatter}
    \\title{{{TITLE}}}
    \\author{{{AUTHOR}}}
    \\affiliation{organization={Your Institution}, city={City}, country={Country}}

    \\begin{abstract}
    {{ABSTRACT}}
    \\end{abstract}

    \\begin{keyword}
    keyword one \\sep keyword two
    \\end{keyword}
    \\end{frontmatter}

    \\linenumbers

    {{BODY}}

    {{BIBLIOGRAPHY}}

    \\end{document}

    """, bst: "elsarticle-num", loads: common.union(["natbib"]))

    static let ieee = Journal(name: "IEEE conference", summary: "IEEEtran, two columns: title, authors, abstract, index terms, numbered references.",
        slug: "ieee", text: """
    \\documentclass[conference]{IEEEtran}
    \\usepackage{amsmath,amssymb}
    \\usepackage{graphicx}
    \\usepackage{cite}
    \\usepackage{hyperref}
    {{PACKAGES}}

    \\title{{{TITLE}}}
    \\author{\\IEEEauthorblockN{{{AUTHOR}}}
    \\IEEEauthorblockA{Your Institution\\\\ City, Country}}

    \\begin{document}
    \\maketitle

    \\begin{abstract}
    {{ABSTRACT}}
    \\end{abstract}

    \\begin{IEEEkeywords}
    keyword one, keyword two
    \\end{IEEEkeywords}

    {{BODY}}

    {{BIBLIOGRAPHY}}

    \\end{document}

    """, bst: "IEEEtran", loads: common.union(["cite"]))

    static let aps = Journal(name: "APS (Physical Review)", summary: "revtex4-2 for Physical Review Letters: the abstract before \\maketitle, affiliations, APS references.",
        slug: "aps", text: """
    \\documentclass[aps,prl,reprint,superscriptaddress]{revtex4-2}
    \\usepackage{amsmath,amssymb}
    \\usepackage{graphicx}
    \\usepackage{hyperref}
    {{PACKAGES}}

    \\begin{document}

    \\title{{{TITLE}}}
    \\author{{{AUTHOR}}}
    \\affiliation{Your Institution, City, Country}
    \\date{\\today}

    \\begin{abstract}
    {{ABSTRACT}}
    \\end{abstract}

    \\maketitle

    {{BODY}}

    {{BIBLIOGRAPHY}}

    \\end{document}

    """, bst: "apsrev4-2", loads: common)

    static let acm = Journal(name: "ACM conference", summary: "acmart (sigconf): title, authors with affiliations, abstract before \\maketitle, keywords.",
        slug: "acm", text: """
    \\documentclass[sigconf]{acmart}
    {{PACKAGES}}

    \\begin{document}

    \\title{{{TITLE}}}
    \\author{{{AUTHOR}}}
    \\affiliation{\\institution{Your Institution}\\city{City}\\country{Country}}

    \\begin{abstract}
    {{ABSTRACT}}
    \\end{abstract}

    \\keywords{keyword one, keyword two}

    \\maketitle

    {{BODY}}

    {{BIBLIOGRAPHY}}

    \\end{document}

    """, bst: "ACM-Reference-Format", loads: common.union(["amsmath", "amssymb", "amsthm", "natbib", "graphicx", "hyperref", "xcolor", "booktabs"]))

    static let amsart = Journal(name: "Mathematics paper (amsart)", summary: "The AMS article class: theorems, the abstract before \\maketitle, addresses at the end.",
        slug: "amsart", text: """
    \\documentclass[11pt]{amsart}
    \\usepackage{amssymb}
    \\usepackage{graphicx}
    \\usepackage{hyperref}
    {{PACKAGES}}

    \\newtheorem{theorem}{Theorem}[section]
    \\newtheorem{lemma}[theorem]{Lemma}
    \\theoremstyle{definition}
    \\newtheorem{definition}[theorem]{Definition}

    \\title{{{TITLE}}}
    \\author{{{AUTHOR}}}
    \\address{Your Institution}
    \\email{you@example.org}

    \\begin{document}

    \\begin{abstract}
    {{ABSTRACT}}
    \\end{abstract}

    \\maketitle

    {{BODY}}

    {{BIBLIOGRAPHY}}

    \\end{document}

    """, bst: "amsplain", loads: common.union(["amsthm", "amsmath"]))

    // MARK: switching a document to a template

    /// A document's main file put into this template: its title, authors, abstract, own packages and macros, body
    /// and bibliography. The document's \input files stay as they are (the new file sits beside the old one).
    func switched(from text: String) -> String {
        let docStart = text.range(of: "\\begin{document}")
        let pre = docStart.map { String(text[..<$0.lowerBound]) } ?? ""
        var body = docStart.map { String(text[$0.upperBound...]) } ?? text
        if let end = body.range(of: "\\end{document}") { body = String(body[..<end.lowerBound]) }

        func command(_ name: String, in s: String) -> (String, Range<String.Index>)? {
            guard let r = s.range(of: #"\\"# + name + #"\s*(\[[^\]]*\])?\s*\{"#, options: .regularExpression) else { return nil }
            var depth = 1, i = r.upperBound
            while i < s.endIndex && depth > 0 {
                let c = s[i]
                if c == "\\" { i = s.index(after: i); if i < s.endIndex { i = s.index(after: i) }; continue }
                if c == "{" { depth += 1 } else if c == "}" { depth -= 1 }
                i = s.index(after: i)
            }
            guard depth == 0 else { return nil }
            return (String(s[r.upperBound..<s.index(before: i)]), r.lowerBound..<i)
        }
        let title = (command("title", in: pre) ?? command("title", in: body))?.0 ?? "Untitled"
        let author = (command("author", in: pre) ?? command("author", in: body))?.0 ?? ""
        var abstract = ""
        if let a = body.range(of: "\\begin{abstract}"), let e = body.range(of: "\\end{abstract}", range: a.upperBound..<body.endIndex) {
            abstract = body[a.upperBound..<e.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines)
            body.removeSubrange(a.lowerBound..<e.upperBound)
        }
        for name in ["title", "author", "date", "affiliation", "address", "email", "affil", "thanks", "keywords"] {
            while let (_, r) = command(name, in: body) { body.removeSubrange(r) }
        }
        for gone in [#"\\maketitle"#, #"\\linenumbers"#, #"\\doublespacing"#, #"\\onehalfspacing"#] {
            body = body.replacingOccurrences(of: gone, with: "", options: .regularExpression)
        }
        // the bibliography: BibTeX's goes where the template puts it; biblatex's and a thebibliography stay
        var bibliography = ""
        if let (names, r) = command("bibliography", in: body) {
            bibliography = "\\bibliographystyle{\(bst)}\n\\bibliography{\(names)}"
            body.removeSubrange(r)
        }
        while let (_, r) = command("bibliographystyle", in: body) { body.removeSubrange(r) }

        // the preamble's own lines: packages the template doesn't load, macros, theorems, ...
        var keep: [String] = []
        var skipping = 0
        for line in pre.components(separatedBy: "\n") {
            let t = line.trimmingCharacters(in: .whitespaces)
            if skipping > 0 { skipping += t.filter { $0 == "{" }.count - t.filter { $0 == "}" }.count; continue }
            if t.hasPrefix("\\documentclass") || t.isEmpty { continue }
            if let m = t.range(of: #"^\\(title|author|date|affil|affiliation|address|email|journal)\b"#, options: .regularExpression) {
                _ = m
                let open = t.filter { $0 == "{" }.count - t.filter { $0 == "}" }.count
                if open > 0 { skipping = open }
                continue
            }
            if let r = t.range(of: #"^\\usepackage(\[[^\]]*\])?\{([^}]*)\}"#, options: .regularExpression) {
                let names = String(t[r]).replacingOccurrences(of: #"^\\usepackage(\[[^\]]*\])?\{"#, with: "", options: .regularExpression).dropLast()
                    .split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
                let mine = names.filter { !loads.contains($0) && !["inputenc", "fontenc", "times", "mathptmx", "fullpage"].contains($0) }
                if mine.isEmpty { continue }
                if mine.count < names.count {
                    keep.append("\\usepackage{" + mine.joined(separator: ",") + "}")
                    continue
                }
            }
            // a class's theorems are declared already in amsart; the document's own come along
            keep.append(line)
        }
        if !bibliography.isEmpty || body.contains("\\cite") && !body.contains("\\printbibliography") && !body.contains("thebibliography") {
            if bibliography.isEmpty { bibliography = "\\bibliographystyle{\(bst)}\n\\bibliography{refs}" }
        }
        var packages = keep.joined(separator: "\n")
        // acmart has a \comment of its own: the changes package then names its own \chcomment
        if slug == "acm" { packages = packages.replacingOccurrences(of: #"\\usepackage(\[[^\]]*\])?\{changes\}"#, with: "\\\\usepackage[commandnameprefix=ifneeded]{changes}", options: .regularExpression) }
        return fill(title: title, author: author, abstract: abstract.isEmpty ? "What the paper is about, in a few sentences." : abstract,
                    body: body.trimmingCharacters(in: .whitespacesAndNewlines), packages: packages, bibliography: bibliography)
    }
}
