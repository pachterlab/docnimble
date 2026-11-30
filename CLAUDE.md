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
- Offsets the two panes exchange are UTF-16 code units into the file: JavaScript string indices and NSString
  locations, the same unit.
- Tests: `cd tests && npm test` (jsdom), `tests/run_webkit.sh` and `tests/run_webkit.sh features` (the built app,
  real WebKit editing). `DOCNIMBLE_TEST_TYPESET=1` with the test hook typesets too and reports the problems found. Build with
  `apps/macos/build_app.sh` (`DOCNIMBLE_ARCHS=arm64` for a quick one-architecture build).
- Match the house style of Fignimble and Manimble: comments say what and why, in plain sentences.
