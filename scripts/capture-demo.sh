#!/usr/bin/env bash
# Capture demo/transcript.txt from real CLI runs against the recorded
# examples. Deterministic: --today is pinned, no network is touched.
set -u
cd "$(dirname "$0")/.."
npm run build > /dev/null
out="demo/transcript.txt"
: > "$out"
run_case() {
  echo "\$ $*" >> "$out"
  "$@" >> "$out" 2>&1
  echo "exit code: $?" >> "$out"
  echo "" >> "$out"
}
echo "# sunsetprobe demo - recorded examples, pinned date, no network" >> "$out"
echo "" >> "$out"
run_case node dist/cli.js check --config examples/clear/sunsetprobe.json --from-file examples/clear/recorded.json --today 2026-12-24
run_case node dist/cli.js check --config examples/sunsetting/sunsetprobe.json --from-file examples/sunsetting/recorded.json --today 2026-12-24
run_case node dist/cli.js check --config examples/gone/sunsetprobe.json --from-file examples/gone/recorded.json --today 2026-12-24
run_case node dist/cli.js explain SUNSETTING
echo "wrote $out"
