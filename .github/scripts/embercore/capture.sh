#!/bin/bash
# Run from the checkout. Only test images, timing samples and diagnostics leave CI.
set -euo pipefail
out="$PWD/.verification/tests/embercore-macos"
verify="$PWD/.github/scripts/idroid/verify.mjs"
mkdir -p "$out"
cd .embercore
root="$PWD/work/root-intel"
bitmap="$root/private/tmp/AnseronRenderProbe.png"
session="$root/private/var/log/apfelkern-session.log"
trap 'scripts/boot.sh stop' EXIT
scripts/boot.sh --panel 1440x900 --panel-port 27042
deadline=$((SECONDS + 240))
while ((SECONDS < deadline)); do
  sleep 5
  if [[ ! -e "$out/boot.png" ]] && timeout 12 python3 scripts/dev/grab.py "$out/boot.png"; then
    echo "::notice::Embercore panel is responding"
  fi
  if [[ -s "$bitmap" && "$(realpath "$bitmap")" == "$root/"* ]]; then
    samples="${bitmap%.png}.json"
    [[ -f "$samples" && "$(realpath "$samples")" == "$root/"* ]]
    node "$(dirname "$verify")/benchmark.mjs" "$samples" "$out/benchmark.json"
    cp "$bitmap" "$out/view.png"
    node "$verify" "$out/view.png"
    if timeout 12 python3 scripts/dev/grab.py "$out/renderer.png" &&
       node "$verify" "$out/renderer.png" >"$out/verification.log" 2>&1; then
      cat "$out/verification.log"
      exit 0
    fi
  fi
done
scripts/boot.sh ps > "$out/processes.txt"
for name in WindowServer loginwindow Finder Probe; do
  echo "$name=$(grep -c "$name" "$out/processes.txt" || true)" >> "$out/status.txt"
done
for file in "$session" "$root/private/tmp/AnseronRenderProbe.err" work/boot/boot.log; do
  if [[ -f "$file" && "$(realpath "$file")" == "$PWD/work/"* ]]; then
    tail -c 32768 "$file" > "$out/$(basename "$file")"
  fi
done
echo "::error::Embercore timed out. $(xargs < "$out/status.txt") view=$(test -s "$out/view.png" && echo yes || echo no) panel=$(test -s "$out/boot.png" && echo yes || echo no)"
if [[ -e "$out/verification.log" ]]; then cat "$out/verification.log"; fi
exit 1
