#!/bin/bash
# Package Docnimble.app as a drag-to-Applications disk image.
#
#   apps/macos/make_dmg.sh [app] [out.dmg]    (defaults: apps/macos/Docnimble.app, apps/macos/.build/Docnimble-macOS.dmg)
#
# LaTeX is not inside: Docnimble typesets with the MacTeX or TeX Live already on the Mac.
set -euo pipefail
# relative arguments are relative to where the script was run from, not to this folder
abs() { [[ "$1" == /* ]] && echo "$1" || echo "$PWD/$1"; }
APP_ARG="${1:+$(abs "$1")}"
OUT_ARG="${2:+$(abs "$2")}"
cd "$(dirname "$0")"
ROOT="$PWD"
APP="${APP_ARG:-$ROOT/Docnimble.app}"
OUT="${OUT_ARG:-$ROOT/.build/Docnimble-macOS.dmg}"
mkdir -p "$(dirname "$OUT")"

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
ditto "$APP" "$STAGE/Docnimble.app"
ln -s /Applications "$STAGE/Applications"
hdiutil create -quiet -volname Docnimble -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov "$OUT"

SIGN_ID="${DOCNIMBLE_SIGN_IDENTITY:-}"
if [[ "$SIGN_ID" == "Developer ID Application"* ]]; then
  codesign -s "$SIGN_ID" --timestamp "$OUT"
fi
echo "built $OUT ($(du -h "$OUT" | cut -f1))"
