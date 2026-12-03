# Docnimble: notes for agents working on the code

- **The .tex file is the source of truth.** The page pane is a view of it that can be edited. Saving from the page
  must never change bytes the user didn't edit. `latex.js` keeps that guarantee: each block remembers its source and
  its page form as first drawn (`canon`). A block whose page form still serializes to `canon` writes back its
  original source verbatim. Keep it that way, and add a test in `tests/latex.test.js` for anything new the page can
  edit.
- Anything the page doesn't understand is shown as written and kept verbatim. Inline, it becomes an atom
  (`contenteditable=false` with `data-tex`); as a block, it becomes a raw card. Prefer that over guessing.
- Swift ↔ page: Swift calls `window.DN` (`load`, `files`, `flush`, `reveal`, `exec`, `undo`, `find`, `insertFigure`, ...);
  the page posts `{type: ready|dirty|edited|reveal|outline|image|chooseFigure|open|mode}` to the `dn` message handler
  (`PageView.swift`). `edited` carries every file the page shows as LaTeX; the app puts them in its buffers
  (`Project.swift`) and the source pane, without drawing the page again.
- A project is the main file's folder: `\input`/`\include` files are drawn in place (`.dn-include`) and saved to
  their own files (`serializeFiles`). Block offsets are per file (`data-file`).
- Parts of a figure edited on their own (caption, picture width, a table's cells) are "segments" spliced into the
  figure's source only when they change (`floatOf`, `data-seg-from/to`, `data-canon`).
- The page keeps its own undo (snapshots of the page), because edits made in script (maths, tables, suggestions)
  are invisible to WebKit's.
- Versions (`Versions.swift`): copies of the project's buffers in `.docnimble/versions/<id>/` (`version.json`,
  `files/`). The redline (`redline.js`) compares two versions drawn by `latex.js`: blocks are lined up by their page
  form, paired blocks are compared word by word (an atom, such as maths or a citation, counts as one word), and
  only the newer version's page is marked. Add a test in `tests/redline.test.js` for new cases.
- Edits from elsewhere become suggestions through one three-way merge (`merge.js`: base, theirs, the page). Base and
  theirs are drawn out of sight; their changed blocks are found on the page and marked there (`\added`/`\deleted` by
  their author), so edits made on the page since stay. The agent's edits (files changed on disk) and a co-author's
  Word copy (read back by `docx.js` and compared with the export kept in `.docnimble/exports/`) both use it.
- Word files are written and read by `docx.js` itself, not pandoc. Equations go to Word as OMML (from KaTeX's
  MathML); the export's custom XML part keeps each equation's LaTeX by its OMML signature, so untouched equations
  come back as written. Swift only zips, unzips and draws pictures (`Word.swift`).
- Offsets the two panes exchange are UTF-16 code units into the file: JavaScript string indices and NSString
  locations, the same unit.
- Tests: `cd tests && npm test` (jsdom), `tests/run_webkit.sh`, `tests/run_webkit.sh features` and
  `tests/run_webkit.sh versions|agent|word|arxiv|ask|templates|tools` (the built app, real WebKit; the hooks are the
  `DOCNIMBLE_TEST_*` variables in `DocumentController.runTestIfAsked`). `DOCNIMBLE_TEST_TYPESET=1` with the test hook typesets too and reports the problems found. Build with
  `apps/macos/build_app.sh` (`DOCNIMBLE_ARCHS=arm64` for a quick one-architecture build).
- The panes' sizes (the terminal's share of the height, the sidebar's width, the source's share) are kept in
  UserDefaults (`layout.*`) by `splitViewDidResizeSubviews`, not by NSSplitView's autosave, which doesn't reliably
  come back; `place` sets them once the window is shown, trying again until the split views take them. `DOCNIMBLE_TEST_SNAPSHOT=<dir>` writes the window and
  the settings as pictures, for looking at the layout.
- The document's font is `\setmainfont` (fontspec, so LuaLaTeX): `Fonts.swift` edits the preamble, lists the Mac's
  fonts and Office's, and installs an Office font in ~/Library/Fonts (`DOCNIMBLE_TEST_FONTS_DIR` in tests).
- Match the house style of Fignimble and Manimble: comments say what and why, in plain sentences.
