import Foundation

/// What a coding agent started in Docnimble's terminal reads first: written into the document's folder under each
/// agent's file name while the document is open, when the folder has no such file of its own, and taken away again
/// when the document closes (if it is still as written).
enum AgentInstructions {
    static let files = ["CLAUDE.md", "AGENTS.md", "GEMINI.md"]

    static let text = """
    # Editing this document from Docnimble

    This folder holds a LaTeX document that is open in Docnimble, a LaTeX editor for macOS. The user sees the LaTeX
    source and the typeset page side by side, and edits either one. (Docnimble wrote this file while the document
    is open, and removes it when it closes. Don't edit it.)

    ## How your edits reach the user

    - The `.tex` files are the document. Edit them in place: Docnimble notices a saved change within a second and
      shows it in both panes. `$DOCNIMBLE_FILE` is the file open in the app.
    - If the user has unsaved edits in the app when you change a file, Docnimble asks them which version to keep.
      So keep your edits focused, and tell the user which file and section you changed.
    - Docnimble typesets with `latexmk` when the user asks (Typeset PDF). You can run
      `latexmk -pdf -interaction=nonstopmode <main>.tex` yourself to check that the document builds. Leave the
      build files where latexmk puts them.
    - The user reviews your edits as suggestions. Docnimble shows what you changed in a .tex file as tracked changes
      (the changes package's `\\added` and `\\deleted`) for the user to accept or reject, and saving writes them into
      the file. Leave `\\added`, `\\deleted`, `\\replaced`, `\\highlight` and `\\comment` as they are: don't accept,
      reject or remove them unless the user asks you to.
    - A request sent from the page names the file, the lines and the passage ("In chapters/methods.tex, lines 12–14
      (the passage …)"). Change only that passage, unless the user asks for more.
    - `.docnimble/versions/` holds the versions the user named (copies of the document). Leave it alone; if the user
      asks for a version of your edits, ask them to name one in Docnimble (File ▸ Name Current Version).

    ## Keep the document editable on the page

    The user also edits the typeset page like a word processor. Docnimble turns those edits back into LaTeX,
    rewriting only the paragraphs they touch. It understands, and lets the user edit on the page:

    - paragraphs, `\\section` to `\\paragraph`, `itemize`, `enumerate` and `description` lists, `quote`, `center`;
    - `\\textbf`, `\\textit`, `\\emph`, `\\underline`, `\\sout`, `\\texttt`, `\\textsuperscript`, `\\textsubscript`,
      `\\textcolor`, `\\href`, sizes like `{\\large ...}`;
    - maths (`$...$`, `\\[...\\]`, `equation`, `align`, ...), `\\footnote`, `\\cite`, `\\ref`, `\\label`;
    - simple `tabular`s, and the captions and picture widths of `figure` and `table`;
    - theorem-like environments, and tracked changes and comments from the `changes` package
      (`\\added`, `\\deleted`, `\\replaced`, `\\highlight[comment=...]`, `\\comment`).

    Anything else is shown on the page as written and kept exactly as written. Prefer the constructs above for text
    the user will want to edit on the page; macros of your own are fine elsewhere.

    ## Working with the user

    - Don't reflow or reformat text you weren't asked to change: the user's own line breaks are kept.
    - If the user is reviewing with tracked changes (the `changes` package is loaded and the text has `\\added` or
      `\\deleted`), make your edits as tracked changes too, with your own author id
      (`\\definechangesauthor[name={Claude}]{AI}` in the preamble, then `\\added[id=AI]{...}`), so they can accept or
      reject them one by one.
    - When the user leaves a comment for you (`\\highlight[comment={...}]{...}` or `\\comment{...}`), answer it by
      editing the text, then resolve it (remove the `\\highlight`, keeping its text) unless they ask you not to.
    """

    /// Write the instructions where the folder has none: the names written.
    static func write(in dir: URL) -> [String] {
        var made: [String] = []
        for n in files {
            let u = dir.appendingPathComponent(n)
            guard !FileManager.default.fileExists(atPath: u.path) else { continue }
            if (try? text.write(to: u, atomically: true, encoding: .utf8)) != nil { made.append(n) }
        }
        return made
    }

    /// Take away the files written, unless they were changed since.
    static func remove(_ names: [String], in dir: URL) {
        for n in names {
            let u = dir.appendingPathComponent(n)
            if (try? String(contentsOf: u, encoding: .utf8)) == text { try? FileManager.default.removeItem(at: u) }
        }
    }
}
