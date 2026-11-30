# Docnimble

A macOS app for writing LaTeX documents. Like Overleaf, it shows the LaTeX source on the left and the typeset
page on the right. Unlike Overleaf, you can also **edit the page directly**, the way you would in Word or Google
Docs, and saving writes your edits back into the LaTeX. A terminal under the two panes runs an AI agent (Claude
Code, Codex, Gemini CLI) that edits the same `.tex` file. Docnimble is a sibling of
[Fignimble](https://github.com/pachterlab/Fignimble) and [Manimble](https://github.com/pachterlab/Manimble).

## How it works

- **The `.tex` files are the document.** Nothing is stored anywhere else.
- **Source (middle):** the LaTeX, with syntax colouring, line numbers, and spelling and grammar checking that skips
  commands, maths and labels. The sidebar lists the project's files and the document's outline.
- **Page (right):** the document typeset as a page you edit like Word or Google Docs. The maths is drawn by
  KaTeX, and section, equation, figure and theorem numbers, `\ref`s and citations are filled in. Its toolbar has:
  - paragraph style, text size, bold, italic, underline, strikethrough, superscript, subscript, monospace and
    colour;
  - alignment, bulleted and numbered lists, and indent;
  - links, inline maths, equations, footnotes, citations from your `.bib` and cross-references to sections,
    figures, tables and equations;
  - tables (cells, rows and columns) and figures (drop a picture on the page, drag to resize, edit the caption);
  - comments, and **Suggesting** mode: your edits become tracked changes you or a co-author accept or reject.
    Both are written with the `changes` package (`\added`, `\deleted`, `\replaced`, `\highlight[comment=…]`), so they
    typeset too;
  - find and replace, and its own undo.
- **The two panes stay in step as you type.** An edit on the page becomes LaTeX in the source. Only the paragraphs
  you touched are rewritten, and they keep their line breaks; everything else stays exactly as written. Packages
  your edits need are added to the preamble. An edit in the source redraws the page. Click a paragraph to find its
  LaTeX, or press ⌘J to go the other way. ⌘S writes the files.
- **Projects with several files:** `\input` and `\include` files are drawn in place on the page and saved back to
  their own files. Open a chapter and Docnimble finds the main file (or reads `% !TEX root = …`).
- **Typeset (⌘T):** runs `latexmk` and shows the exact PDF in the PDF tab. ⌘-click the PDF to jump to the source,
  or press ⌥⌘J to find the source line in the PDF (SyncTeX). Errors and warnings are listed under Problems and
  marked on their lines.
- **Terminal (bottom):** a shell in the document's folder, with a Run button for your agent (Claude Code, Codex,
  Gemini CLI). While a document is open, Docnimble writes instructions for the agent (`CLAUDE.md`, `AGENTS.md`,
  `GEMINI.md`, only where the folder has none) and removes them on close. When the agent changes a file, both panes
  show it.
- **New Document** starts from a template: article, article with bibliography, report or thesis (chapters in
  their own files), letter, Beamer presentation, NIH Specific Aims, NSF Project Description.

## Building

```sh
cd apps/macos && ./build_app.sh        # Docnimble.app, universal (DOCNIMBLE_ARCHS=arm64 for one slice)
open Docnimble.app --args path/to/main.tex
```

You need Xcode or the Command Line Tools (Swift 5.9 or later). Typesetting needs MacTeX or TeX Live.

## Tests

```sh
cd tests && npm install && npm test   # the LaTeX <-> page converter, with jsdom
tests/run_webkit.sh                   # real edits in the app's page, saved; prints the diff of the .tex
tests/run_webkit.sh features          # \input files, citations, suggesting, comments, tables, undo, find, ...
```

## Layout

| Path | What |
|---|---|
| `apps/macos/Sources/Docnimble/` | the app (Swift/AppKit): window, project, sidebar, source editor, page view, PDF and SyncTeX, terminal and problems, templates |
| `apps/macos/Resources/web/latex.js` | LaTeX → blocks → editable page, and the page → LaTeX |
| `apps/macos/Resources/web/editor.js` | the page's editing: toolbar, popovers, suggesting, comments, tables, find, undo; the bridge to Swift |
| `apps/macos/Resources/web/katex/` | KaTeX 0.16.11 (MIT) |
| `tests/` | converter tests (Node), the WebKit edit test, sample documents |

## Releasing

`./set_version.sh X.Y.Z`, commit, then push a tag `vX.Y.Z`. The release workflow builds, signs and notarizes the app
and publishes `Docnimble-macOS.dmg` and `.zip`. It needs the same Apple secrets as Fignimble and Manimble (see the
top of `.github/workflows/release.yml`).
