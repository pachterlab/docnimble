import Foundation

/// The documents File ▸ New starts from: each a folder of files, its main file first.
struct Template {
    let name: String
    let summary: String
    let files: [(String, String)]

    static let all: [Template] = [article, articleBib, report, letter, beamer, nih, nsf] + Journal.all.map(\.template)

    static let sampleBib = """
    @article{knuth84,
      author  = {Donald E. Knuth},
      title   = {Literate Programming},
      journal = {The Computer Journal},
      volume  = {27},
      number  = {2},
      pages   = {97--111},
      year    = {1984}
    }

    """

    static let article = Template(name: "Article", summary: "A paper: title, abstract, sections.", files: [("main.tex", """
    \\documentclass[11pt]{article}
    \\usepackage{amsmath,amssymb,amsthm}
    \\usepackage{graphicx}
    \\usepackage{hyperref}

    \\newtheorem{theorem}{Theorem}
    \\newtheorem{lemma}[theorem]{Lemma}

    \\title{Untitled}
    \\author{}
    \\date{\\today}

    \\begin{document}
    \\maketitle

    \\begin{abstract}
    What the paper is about, in a few sentences.
    \\end{abstract}

    \\section{Introduction}

    Start writing here, on the page or in the source.

    \\end{document}

    """)])

    static let articleBib = Template(name: "Article with bibliography", summary: "A paper with a .bib file and natbib citations.", files: [
        ("main.tex", """
        \\documentclass[11pt]{article}
        \\usepackage{amsmath,amssymb}
        \\usepackage{graphicx}
        \\usepackage[numbers]{natbib}
        \\usepackage{hyperref}

        \\title{Untitled}
        \\author{}
        \\date{\\today}

        \\begin{document}
        \\maketitle

        \\section{Introduction}

        Literate programming~\\cite{knuth84} describes programs as works of literature.

        \\bibliographystyle{plainnat}
        \\bibliography{refs}

        \\end{document}

        """),
        ("refs.bib", """
        @article{knuth84,
          author  = {Donald E. Knuth},
          title   = {Literate Programming},
          journal = {The Computer Journal},
          volume  = {27},
          number  = {2},
          pages   = {97--111},
          year    = {1984}
        }

        """)])

    static let report = Template(name: "Report or thesis", summary: "Chapters in their own files, \\include'd from main.tex.", files: [
        ("main.tex", """
        \\documentclass[11pt]{report}
        \\usepackage{amsmath,amssymb,amsthm}
        \\usepackage{graphicx}
        \\usepackage{hyperref}

        \\title{Untitled}
        \\author{}
        \\date{\\today}

        \\begin{document}
        \\maketitle
        \\tableofcontents

        \\include{chapters/introduction}
        \\include{chapters/methods}

        \\end{document}

        """),
        ("chapters/introduction.tex", """
        % !TEX root = ../main.tex
        \\chapter{Introduction}

        The first chapter.

        """),
        ("chapters/methods.tex", """
        % !TEX root = ../main.tex
        \\chapter{Methods}

        The second chapter.

        """)])

    static let letter = Template(name: "Letter", summary: "A letter, with address, opening and closing.", files: [("main.tex", """
    \\documentclass[11pt]{letter}
    \\usepackage[margin=1in]{geometry}
    \\signature{Your Name}
    \\address{Your address \\\\ City}

    \\begin{document}
    \\begin{letter}{Recipient \\\\ Their address \\\\ City}
    \\opening{Dear Recipient,}

    The body of the letter.

    \\closing{Sincerely,}
    \\end{letter}
    \\end{document}

    """)])

    static let beamer = Template(name: "Presentation (Beamer)", summary: "Slides: one frame each.", files: [("main.tex", """
    \\documentclass{beamer}
    \\usetheme{default}

    \\title{Untitled}
    \\author{}
    \\date{\\today}

    \\begin{document}

    \\begin{frame}
    \\titlepage
    \\end{frame}

    \\begin{frame}{First slide}
    \\begin{itemize}
      \\item A point.
      \\item Another point.
    \\end{itemize}
    \\end{frame}

    \\end{document}

    """)])

    static let nih = Template(name: "NIH grant (Specific Aims)", summary: "Letter paper, half-inch margins, 11 pt Arial-like type.", files: [("main.tex", """
    \\documentclass[11pt]{article}
    \\usepackage[letterpaper,margin=0.5in]{geometry}
    \\usepackage{helvet}
    \\renewcommand{\\familydefault}{\\sfdefault}
    \\usepackage{amsmath}
    \\usepackage{graphicx}
    \\usepackage{hyperref}
    \\pagestyle{empty}

    \\begin{document}

    \\section*{Specific Aims}

    The problem and why it matters.

    \\paragraph{Aim 1.} What the first aim will establish.

    \\paragraph{Aim 2.} What the second aim will establish.

    The expected outcomes and their impact.

    \\end{document}

    """)])

    static let nsf = Template(name: "NSF proposal", summary: "Project Description: 1-inch margins, 11 pt.", files: [("main.tex", """
    \\documentclass[11pt]{article}
    \\usepackage[letterpaper,margin=1in]{geometry}
    \\usepackage{amsmath,amssymb}
    \\usepackage{graphicx}
    \\usepackage{hyperref}

    \\begin{document}

    \\section*{Project Description}

    \\subsection*{Intellectual Merit}

    What the project will advance.

    \\subsection*{Broader Impacts}

    Who benefits, and how.

    \\end{document}

    """)])

    /// Write the template's files into a new folder; the main file's URL.
    func create(in folder: URL) throws -> URL {
        let fm = FileManager.default
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        for (path, text) in files {
            let u = folder.appendingPathComponent(path)
            try fm.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
            guard !fm.fileExists(atPath: u.path) else { throw CocoaError(.fileWriteFileExists, userInfo: [NSFilePathErrorKey: u.path]) }
            try text.write(to: u, atomically: true, encoding: .utf8)
        }
        return folder.appendingPathComponent(files[0].0)
    }
}
