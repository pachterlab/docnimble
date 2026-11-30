#!/bin/bash
# Build Docnimble.app (native Swift + the page's web files) next to this script.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"
# Prefer the complete Xcode toolchain when installed: the Command Line Tools can lag behind the SDK.
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode.app/Contents/Developer ]]; then
  export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi
mkdir -p "$ROOT/.build/swift-cache" "$ROOT/.build/swift-config" "$ROOT/.build/swift-security" "$ROOT/.build/module-cache"
export CLANG_MODULE_CACHE_PATH="$ROOT/.build/module-cache"
# A universal binary: one SwiftPM build per architecture, joined with lipo (`swift build --arch a --arch b` hands the
# build to Xcode's build system, which fails on SwiftTerm's build-tool plugin). DOCNIMBLE_ARCHS="arm64" builds one.
DOCNIMBLE_ARCHS="${DOCNIMBLE_ARCHS:-arm64 x86_64}"
SLICES=()
for arch in $DOCNIMBLE_ARCHS; do
  SWIFT_ARGS=(-c release --triple "$arch-apple-macosx13.0"
    --cache-path "$ROOT/.build/swift-cache"
    --config-path "$ROOT/.build/swift-config"
    --security-path "$ROOT/.build/swift-security")
  swift build "${SWIFT_ARGS[@]}"
  SLICES+=("$(swift build "${SWIFT_ARGS[@]}" --show-bin-path)/Docnimble")
done
mkdir -p "$ROOT/.build/universal"
lipo -create "${SLICES[@]}" -output "$ROOT/.build/universal/Docnimble"
VERSION="$(cat "$ROOT/../../VERSION")"
APP="$ROOT/Docnimble.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$ROOT/.build/universal/Docnimble" "$APP/Contents/MacOS/Docnimble"
rsync -a "$ROOT/Resources/web/" "$APP/Contents/Resources/web/"
cp "$ROOT/assets/Docnimble.icns" "$APP/Contents/Resources/docnimble.icns"

cat > "$APP/Contents/Info.plist" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Docnimble</string>
<key>CFBundleDisplayName</key><string>Docnimble</string>
<key>CFBundleIdentifier</key><string>org.pachterlab.Docnimble</string>
<key>CFBundleExecutable</key><string>Docnimble</string>
<key>CFBundleIconFile</key><string>docnimble</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>$VERSION</string>
<key>CFBundleShortVersionString</key><string>$VERSION</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>CFBundleDocumentTypes</key><array>
  <dict><key>CFBundleTypeName</key><string>LaTeX Document</string><key>CFBundleTypeRole</key><string>Editor</string>
    <key>LSHandlerRank</key><string>Alternate</string>
    <key>CFBundleTypeExtensions</key><array><string>tex</string></array></dict>
</array>
</dict></plist>
PL
if [[ -n "${DOCNIMBLE_ENTITLEMENTS:-}" ]]; then ENT=(--entitlements "$DOCNIMBLE_ENTITLEMENTS"); else ENT=(); fi
# A stable local identity keeps macOS's folder-access grants across rebuilds (an ad-hoc signature changes each time).
SIGN_ID="${DOCNIMBLE_SIGN_IDENTITY:-Manimble Local Signing}"
if [[ "$SIGN_ID" == "Developer ID Application"* ]]; then
  codesign -s "$SIGN_ID" --force --options runtime --timestamp ${ENT[@]+"${ENT[@]}"} "$APP"
  codesign --verify --strict --verbose=2 "$APP"
elif security find-identity -p codesigning | grep -q "\"$SIGN_ID\""; then
  codesign -s "$SIGN_ID" --force "$APP" >/dev/null 2>&1 || codesign -s - --force "$APP" >/dev/null 2>&1 || true
else
  codesign -s - --force "$APP" >/dev/null 2>&1 || true
fi
echo "built $APP ($(lipo -archs "$APP/Contents/MacOS/Docnimble"))"
