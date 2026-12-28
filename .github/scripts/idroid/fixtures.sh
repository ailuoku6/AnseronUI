#!/bin/bash
# Prepare only the two ad-hoc probes for a separate fixture ref. Verify their
# inputs on the runner so source edits cannot silently test a stale app.
set -euo pipefail
cd "$(dirname "$0")/../../.."
export LC_ALL=C
inputs() {
  shasum -a 256 .github/scripts/idroid/{build.sh,Probe.swift} \
    packages/render-{ios,macos}/Sources/AnseronUIRender*/{Renderer,Animation,Canvas,DateTimePicker,Extensions}.swift \
    packages/render-macos/Sources/AnseronUIRenderMacOS/{Protocol,Text,MediaViews,BackgroundBlur}.swift \
    packages/render-{ios,macos}/Sources/AnseronUICoreC/* packages/core/native/include/*.h
}
out=.verification/idroid/fixtures
case "${1-}" in
  prepare)
    mkdir -p "$out"
    inputs > "$out/sources.sha256"
    for system in ios macos; do
      bash .github/scripts/idroid/build.sh "$system"
      codesign --verify --strict ".verification/idroid/$system/Probe.app"
      (cd ".verification/idroid/$system" && COPYFILE_DISABLE=1 tar czf "../fixtures/$system.tgz" Probe.app)
    done
    ;;
  extract)
    [[ $2 == ios || $2 == macos ]]
    inputs | diff -u "$out/sources.sha256" -
    mkdir -p ".verification/idroid/$2"
    tar xzf "$out/$2.tgz" -C ".verification/idroid/$2"
    ;;
  *) echo 'Usage: fixtures.sh prepare | extract ios|macos' >&2; exit 1 ;;
esac
