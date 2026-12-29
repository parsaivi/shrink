#!/bin/bash
# Builds Shrink.app in this folder. With --release it also packs ffmpeg inside and makes dist/Shrink-mac.zip.
set -euo pipefail
cd "$(dirname "$0")"
version=${VERSION:-1.0.0}
swift build -c release
app=Shrink.app
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" .build/Shrink.iconset
cp .build/release/Shrink "$app/Contents/MacOS/Shrink"
swift icon.swift .build/Shrink.iconset
iconutil -c icns .build/Shrink.iconset -o "$app/Contents/Resources/Shrink.icns"
cat > "$app/Contents/Info.plist" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Shrink</string>
<key>CFBundleIdentifier</key><string>io.github.parsaivi.shrink</string>
<key>CFBundleExecutable</key><string>Shrink</string>
<key>CFBundleIconFile</key><string>Shrink</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>$version</string>
<key>LSMinimumSystemVersion</key><string>15.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>CFBundleDocumentTypes</key><array><dict>
<key>CFBundleTypeName</key><string>Video</string>
<key>CFBundleTypeRole</key><string>Viewer</string>
<key>LSHandlerRank</key><string>Alternate</string>
<key>LSItemContentTypes</key><array><string>public.movie</string><string>org.matroska.mkv</string><string>org.webmproject.webm</string></array>
</dict></array>
</dict></plist>
P

if [ "${1:-}" = --release ]; then
  # Static ffmpeg 9.1 for Apple silicon, GPL. Its build recipe is at https://git.martin-riedl.de/ffmpeg/build-script
  from=https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1
  mkdir -p "$app/Contents/Helpers" .build/ffmpeg
  while read -r sum name; do
    zip=.build/ffmpeg/$name.zip
    [ -f "$zip" ] || curl -fsSL --retry 3 -o "$zip" "$from/$name.zip"
    echo "$sum  $zip" | shasum -a 256 -c -
    unzip -qo "$zip" "$name" -d "$app/Contents/Helpers"
  done <<'S'
1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1 ffmpeg
6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd ffprobe
S
  cp THIRD-PARTY.md "$app/Contents/Resources/"
fi
codesign --force --sign - "$app"
if [ "${1:-}" = --release ]; then
  mkdir -p dist
  ditto -c -k --keepParent "$app" dist/Shrink-mac.zip
fi
echo "Made $PWD/$app"
