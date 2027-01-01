#!/bin/bash
# Run from the checkout against a built, independent npm app.
set -eu
probe="$(cd "$(dirname "$0")" && pwd)/Integration.swift"
cd "$1"
sdk=.anseronui/sdk
out=.verification/macos
sources=()
while IFS= read -r file; do
    sources+=("$file")
done < <(node -p 'require("./.anseronui/plugins/macos.json").sources.join("\n")')
xcrun swiftc -swift-version 5 -Onone -D DEBUG -target arm64-apple-macosx14.0 \
    -sdk "$(xcrun --sdk macosx --show-sdk-path)" -module-cache-path "$out/module-cache" \
    -I "$sdk/packages/render-macos/Sources/AnseronUICoreC" -parse-as-library \
    "$sdk"/packages/render-macos/Sources/AnseronUIRenderMacOS/*.swift "${sources[@]}" \
    .anseronui/plugins/GeneratedMacOSPlugins.swift "$probe" "$out/transport.o" \
    "$sdk/.verification/core-macos-arm64/entry.lib.a" -framework AppKit -framework AVFoundation \
    -framework AVKit -framework QuartzCore -o "$out/switch-test"
"$out/switch-test" "$(node -p 'require("./anseronui.config.json").buildId')"
