#!/bin/sh
# Builds GPG for All.app with only the Xcode Command Line Tools (no Xcode).
# It compiles the two small Swift programs, assembles the app and extension
# bundles by hand, and signs them ad-hoc (no Apple account needed).
#
#   sh scripts/build-safari-clt.sh            build into "build/GPG for All.app"
#   sh scripts/build-safari-clt.sh --install  also copy to ~/Applications and register it
#   sh scripts/build-safari-clt.sh --zip      also make build/GPG-for-All-<version>.zip for a release
#   sh scripts/build-safari-clt.sh --dmg      also make build/GPG-for-All-<version>.dmg, the styled installer
#
# Set GPGMAIL_PREVIEW=1 for a test copy, "GPG for All test", which sits beside the
# installed app and has its own saved key.
set -e

if { [ "$GPGMAIL_PREVIEW" = "1" ] || [ "$GPGMAIL_COMPOSE" = "1" ] || [ "$GPGMAIL_SIGNATURES" = "1" ]; } && { [ "$1" = "--zip" ] || [ "$1" = "--dmg" ]; }; then
  echo "Test builds can't be packaged for release. Unset GPGMAIL_PREVIEW, GPGMAIL_COMPOSE and GPGMAIL_SIGNATURES." >&2
  exit 1
fi
cd "$(dirname "$0")/.."

MIN_OS=14.0
VERSION=$(node -p "require('./extension/manifest.json').version")
BUILD=$(date +%Y%m%d%H%M)
# Apple silicon only. Intel Macs are no longer supported.
ARCHS="arm64"
SDK=$(xcrun --show-sdk-path)

OUT=build
# Test builds get their own name and bundle ID, so they sit beside the released
# app and never share its saved key.
NAME="GPG for All"
ID=local.gpgmail
if [ "$GPGMAIL_PREVIEW" = "1" ] || [ "$GPGMAIL_COMPOSE" = "1" ] || [ "$GPGMAIL_SIGNATURES" = "1" ]; then
  NAME="GPG for All test"
  ID=local.gpgmail.test
fi
APP="$OUT/$NAME.app"
APPEX="$APP/Contents/PlugIns/GPGmail Extension.appex"

npm run --silent build

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$APPEX/Contents/MacOS" "$APPEX/Contents/Resources"

fill() { sed -e "s/__VERSION__/$VERSION/" -e "s/__BUILD__/$BUILD/" -e "s/__MIN_OS__/$MIN_OS/" -e "s/local\.gpgmail/$ID/" "$1" > "$2"; }
fill native/App-Info.plist "$APP/Contents/Info.plist"
fill native/Extension-Info.plist "$APPEX/Contents/Info.plist"
printf 'APPL????' > "$APP/Contents/PkgInfo"

# compile <arch> <output> <swiftc args...>
compile() {
  arch=$1; out=$2; shift 2
  swiftc -sdk "$SDK" -target "$arch-apple-macos$MIN_OS" -O -swift-version 5 "$@" -o "$out.$arch"
}
universal() {
  out=$1
  set --
  for a in $ARCHS; do set -- "$@" "$out.$a"; done
  lipo -create "$@" -output "$out"
  rm -f "$@"
}

echo "Compiling extension..."
for a in $ARCHS; do
  compile "$a" "$APPEX/Contents/MacOS/GPGmail Extension" \
    -parse-as-library -application-extension -module-name GPGmailExtension \
    -framework Foundation -framework SafariServices \
    -Xlinker -e -Xlinker _NSExtensionMain \
    native/SafariWebExtensionHandler.swift
done
universal "$APPEX/Contents/MacOS/GPGmail Extension"

echo "Compiling app..."
sed "s/local\.gpgmail/$ID/" native/main.swift > "$OUT/main.swift"
for a in $ARCHS; do
  compile "$a" "$APP/Contents/MacOS/GPGmail" \
    -module-name GPGmail -framework AppKit -framework SafariServices \
    "$OUT/main.swift"
done
universal "$APP/Contents/MacOS/GPGmail"
rm "$OUT/main.swift"

# The web extension itself: manifest, scripts, options page, icons.
rsync -a --exclude '*.LEGAL.txt' extension/ "$APPEX/Contents/Resources/"
if [ "$NAME" != "GPG for All" ]; then
  # So the two can be told apart in Finder and in Safari's settings.
  for plist in "$APP/Contents/Info.plist" "$APPEX/Contents/Info.plist"; do
    plutil -replace CFBundleDisplayName -string "$NAME" "$plist"
  done
  sed -i '' 's/"name": "[^"]*"/"name": "GPG for All test"/' "$APPEX/Contents/Resources/manifest.json"
fi
# App icon from the extension's PNGs.
ICONSET="$OUT/AppIcon.iconset"
rm -rf "$ICONSET" && mkdir -p "$ICONSET"
for s in 128 256 512; do
  cp "extension/icons/icon-$s.png" "$ICONSET/icon_${s}x${s}.png"
done
cp extension/icons/icon-256.png "$ICONSET/icon_128x128@2x.png"
cp extension/icons/icon-512.png "$ICONSET/icon_256x256@2x.png"
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"
rm -rf "$ICONSET"

echo "Signing (ad-hoc)..."
# Files copied from a download carry extended attributes that codesign rejects.
xattr -cr "$APP"
codesign --force --sign - --timestamp=none --entitlements native/sandbox.entitlements "$APPEX"
codesign --force --sign - --timestamp=none --entitlements native/sandbox.entitlements "$APP"
codesign --verify --deep --strict "$APP"

echo "Built $APP"

if [ "$1" = "--zip" ]; then
  ZIP="$OUT/GPG-for-All-$VERSION.zip"
  rm -f "$ZIP"
  ditto -c -k --keepParent "$APP" "$ZIP"
  echo "Packaged $ZIP"
fi

if [ "$1" = "--dmg" ]; then
  bash scripts/make-dmg.sh "$APP" "$OUT/GPG-for-All-$VERSION.dmg"
fi

if [ "$1" = "--install" ]; then
  DEST="$HOME/Applications/$NAME.app"
  mkdir -p "$HOME/Applications"
  rm -rf "$DEST"
  cp -R "$APP" "$DEST"
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$DEST"
  pluginkit -a "$DEST/Contents/PlugIns/GPGmail Extension.appex"
  echo "Installed $DEST"
fi
