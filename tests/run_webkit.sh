#!/bin/bash
# Edit documents in the app's real page (WebKit) the way a person does, save, and show what changed:
#   tests/run_webkit.sh            the sample document (webkit_edits.js): formatting, typing, lists, headings
#   tests/run_webkit.sh features   a project (webkit_features.js): \input, citations, suggesting, comments, tables, ...
# through the app's DOCNIMBLE_TEST hook. Build the app first (apps/macos/build_app.sh).
set -euo pipefail
cd "$(dirname "$0")"
APP="${APP:-../apps/macos/Docnimble.app}"
T="$(mktemp -d)"
if [ "${1:-}" = features ]; then
  cp -R fixtures/project/ "$T/"
  SCRIPT=webkit_features.js; ORIG=fixtures/project
else
  cp fixtures/sample.tex "$T/main.tex"
  SCRIPT=webkit_edits.js; ORIG=fixtures/sample.tex
fi
DOCNIMBLE_TEST="$T/out.json" DOCNIMBLE_TEST_SCRIPT="$PWD/$SCRIPT" "$APP/Contents/MacOS/Docnimble" "$T/main.tex" >/dev/null 2>&1
python3 - "$T/out.json" <<'PY'
import json, sys
r = json.load(open(sys.argv[1]))
if r.get("error"): sys.exit("script failed: " + r["error"])
assert not r["dirty"], "still unsaved after saving: %s" % r["dirty"]
s = {k: v for k, v in r["script"].items() if k != "save"}
if s: print(json.dumps(s, indent=1))
PY
if [ -d "$ORIG" ]; then diff -ru -x out.json -x CLAUDE.md -x AGENTS.md -x GEMINI.md "$ORIG" "$T" || true; else diff "$ORIG" "$T/main.tex" || true; fi
