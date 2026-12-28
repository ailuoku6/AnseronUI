#!/bin/bash
# Build just the renderer and test host. No SDKs, provisioning profiles or
# framework binaries leave the build machine.
set -euo pipefail
cd "$(dirname "$0")/../../.."
case "${1-}" in
  ios) sdk=iphoneos; target=arm64-apple-ios15.0; module=AnseronUIRenderIOS ;;
  simulator) sdk=iphonesimulator; target=arm64-apple-ios15.0-simulator; module=AnseronUIRenderIOS ;;
  macos) sdk=macosx; target=x86_64-apple-macosx14.0; module=AnseronUIRenderMacOS ;;
  *) echo 'Usage: build.sh ios|simulator|macos' >&2; exit 1 ;;
esac
platform=${1/simulator/ios}
scene=""
if [[ $platform == ios ]]; then
  scene='<key>UIApplicationSceneManifest</key><dict><key>UIApplicationSupportsMultipleScenes</key><false/></dict>'
fi
out=.verification/idroid/$1
bundle=$out/Probe.app
dir=$bundle
exe=Probe
src=packages/render-$platform/Sources/$module
files=("$src"/{Renderer,Animation,Canvas,DateTimePicker,Extensions}.swift)
if [[ $platform == macos ]]; then
  files+=("$src"/{BackgroundBlur,MediaViews,Protocol,Text}.swift)
  dir=$bundle/Contents
  exe=MacOS/Probe
fi
mkdir -p "$dir/$(dirname "$exe")"
cat > "$dir/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>org.anseronui.renderprobe</string>
<key>CFBundleExecutable</key><string>Probe</string>
<key>CFBundleName</key><string>Probe</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>UILaunchScreen</key><dict/>
$scene
</dict></plist>
PLIST
if [[ $(uname -s) == Linux ]]; then
  case "$1" in
    ios) compiler=(ios-arm64-swiftc) ;;
    macos) compiler=(macos-x64-swiftc) ;;
    *) echo 'Simulator builds require Xcode' >&2; exit 1 ;;
  esac
else
  compiler=(xcrun --sdk "$sdk" swiftc -sdk "$(xcrun --sdk "$sdk" --show-sdk-path)" -target "$target")
fi
"${compiler[@]}" -parse-as-library -swift-version 5 -module-cache-path "$out/cache" -Osize -whole-module-optimization \
    -I "packages/render-$platform/Sources/AnseronUICoreC" "${files[@]}" .github/scripts/idroid/Probe.swift -o "$dir/$exe"
if [[ $(uname -s) == Linux ]]; then
  rcodesign sign "$bundle"
else
  xcrun strip -x "$dir/$exe"
  codesign -fs - --timestamp=none "$bundle"
fi
