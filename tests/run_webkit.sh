#!/bin/bash
# Edit documents in the app's real page (WebKit) the way a person does, save, and show what changed:
#   tests/run_webkit.sh            the sample document (webkit_edits.js): formatting, typing, lists, headings
#   tests/run_webkit.sh features   a project (webkit_features.js): \input, citations, suggesting, comments, tables, ...
#   tests/run_webkit.sh versions   the sample's edits between two named versions: the redline of them, then the first
#                                  restored (so no diff); the project is a git repository, whose commit is listed too
#   tests/run_webkit.sh agent      an agent rewrites chapters/one.tex: its edits come back as suggestions
#   tests/run_webkit.sh word       the project to Word, a co-author's edits back as suggestions
#   tests/run_webkit.sh arxiv      the project's arXiv upload
#   tests/run_webkit.sh ask        what the page's Ask sends to the agent
#   tests/run_webkit.sh templates  every template, and the project switched to each journal's, typeset
#   tests/run_webkit.sh tools      the font menu, Insert, special characters, the counts, the messages, an Office font
#                                  installed (in a folder of the test's), and the redline saved as PDF, Word and LaTeX
# through the app's DOCNIMBLE_TEST hook. Build the app first (apps/macos/build_app.sh).
set -euo pipefail
cd "$(dirname "$0")"
APP="${APP:-../apps/macos/Docnimble.app}"
T="$(mktemp -d)"
EXTRA=()
MODE="${1:-}"
if [ "$MODE" = versions ]; then
  cp fixtures/sample.tex "$T/main.tex"
  SCRIPT=webkit_edits.js; ORIG=fixtures/sample.tex; EXTRA=(DOCNIMBLE_TEST_VERSIONS=1)
  (cd "$T" && git init -q && git add main.tex && git -c user.name=Test -c user.email=t@example.org commit -q -m "First draft")
elif [ "$MODE" = agent ] || [ "$MODE" = word ] || [ "$MODE" = arxiv ] || [ "$MODE" = ask ] || [ "$MODE" = templates ]; then
  cp -R fixtures/project/ "$T/"
  ORIG=fixtures/project; SCRIPT=webkit_wait.js
  # a figure, for Word and arXiv
  mkdir -p "$T/figures"
  sips -s format png /System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/GenericDocumentIcon.icns --out "$T/figures/icon.png" >/dev/null 2>&1 || true
  perl -0pi -e 's/\\begin\{tabular\}/\\begin{figure}\n  \\centering\n  \\includegraphics[width=0.4\\linewidth]{figures\/icon}\n  \\caption{An icon.}\n\\end{figure}\n\n\\begin{tabular}/' "$T/main.tex"
  case "$MODE" in
    agent) EXTRA=(DOCNIMBLE_TEST_AGENT="chapters/one.tex=$PWD/fixtures/agent_one.tex") ;;
    word) EXTRA=(DOCNIMBLE_TEST_WORD="$T" "DOCNIMBLE_TEST_WORD_EDIT=The method has two steps.→The method has two short steps.|. We review the →. We briefly review the |>An icon.<→>A small icon.<") ;;
    arxiv) EXTRA=(DOCNIMBLE_TEST_ARXIV=1) ;;
    ask) EXTRA=(DOCNIMBLE_TEST_ASK=1); SCRIPT=webkit_ask.js ;;
    templates) EXTRA=(DOCNIMBLE_TEST_TEMPLATES="$T/templates") ;;
  esac
elif [ "$MODE" = tools ]; then
  cp fixtures/sample.tex "$T/main.tex"
  SCRIPT=webkit_tools.js; ORIG=fixtures/sample.tex
  EXTRA=(DOCNIMBLE_TEST_TOOLS="$T" DOCNIMBLE_TEST_FONTS_DIR="$T/fonts")
elif [ "${1:-}" = features ]; then
  cp -R fixtures/project/ "$T/"
  SCRIPT=webkit_features.js; ORIG=fixtures/project
else
  cp fixtures/sample.tex "$T/main.tex"
  SCRIPT=webkit_edits.js; ORIG=fixtures/sample.tex
fi
env ${EXTRA[@]+"${EXTRA[@]}"} DOCNIMBLE_TEST="$T/out.json" DOCNIMBLE_TEST_SCRIPT="$PWD/$SCRIPT" "$APP/Contents/MacOS/Docnimble" "$T/main.tex" >/dev/null 2>&1
if [ "$MODE" = templates ]; then
  # every template typesets, and so does the project in each journal's
  fail=0
  for d in "$T"/templates/new-*; do
    (cd "$d" && latexmk -pdf -interaction=nonstopmode main.tex >/dev/null 2>&1) && echo "ok   new: $(head -1 "$d/main.tex")" || { echo "FAIL new: $d $(head -1 "$d/main.tex")"; fail=1; }
  done
  for f in "$T"/main-*.tex; do
    (cd "$T" && latexmk -pdf -interaction=nonstopmode "$(basename "$f")" >/dev/null 2>&1) && echo "ok   switched: $(basename "$f")" || { echo "FAIL switched: $f"; fail=1; }
  done
  exit $fail
fi
python3 - "$T/out.json" <<'PY'
import json, sys
r = json.load(open(sys.argv[1]))
if r.get("error"): sys.exit("script failed: " + r["error"])
assert not r["dirty"], "still unsaved after saving: %s" % r["dirty"]
s = {k: v for k, v in r["script"].items() if k != "save"}
for k in ("versions", "agent", "word", "arxiv", "asked", "tools", "header", "keys"):
    if k in r: s[k] = r[k]
if "agent" in r: s["agent"].pop("buffer", None)
if s: print(json.dumps(s, indent=1, ensure_ascii=False))
PY
if [ -d "$ORIG" ]; then diff -ru -x out.json -x .docnimble -x '*.docx' -x figures -x '*.aux' -x '*.log' -x '*.fls' -x '*.fdb_latexmk' -x '*.bbl' -x '*.blg' -x '*.pdf' -x '*.synctex.gz' -x '*.zip' -x fonts -x '*.tex.bak' -x .git -x CLAUDE.md -x AGENTS.md -x GEMINI.md "$ORIG" "$T" || true; else diff "$ORIG" "$T/main.tex" || true; fi
