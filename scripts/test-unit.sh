#!/bin/sh
# npm test runs the unit suite; explicit file arguments run only that selection.
# tests/unit needs no build. tests/runtime starts the built editor runtime (npm run test:runtime).
set -eu
# The floor is the one package.json promises; an older Node fails in ways that look like test bugs.
node -e '
const need = require("./package.json").engines.node.match(/(\d+)\.(\d+)\.(\d+)/).slice(1).map(Number);
const have = process.versions.node.split(".").map(Number);
const older = need.findIndex((part, i) => have[i] !== part);
if (older !== -1 && have[older] < need[older]) {
  console.error("Tests need Node " + need.join(".") + " or newer; this is " + process.versions.node + " (see .nvmrc).");
  process.exit(1);
}'
# Node's implicit discovery also walks Playwright and helper files.
has_selection=false
needs_runtime=false
for argument do
  case "$argument" in
    *.test.ts | tests/*) has_selection=true ;;
  esac
  case "$argument" in
    tests/runtime/* | */tests/runtime/*) needs_runtime=true ;;
  esac
done
if [ "$has_selection" = false ]; then
  set -- "$@" tests/unit/*.test.ts
fi
# One line instead of an ENOENT per test.
runtime=native/editor-engine/.build/runtime
if [ "$needs_runtime" = true ] && { [ ! -x "$runtime/bin/ffmpeg" ] || [ ! -x "$runtime/reels-editor" ]; }; then
  echo "tests/runtime needs the editor runtime at $runtime; run: npm run build:editor" >&2
  exit 1
fi
# Isolated test processes share V8 bytecode. Coverage runs need freshly compiled functions.
case "${NODE_OPTIONS:-} $*" in
  *--experimental-test-coverage* | *--test-coverage*) ;;
  *)
    if [ -z "${NODE_V8_COVERAGE:-}" ]; then
      export NODE_COMPILE_CACHE="${NODE_COMPILE_CACHE:-$PWD/node_modules/.cache/reels-dashboard/node-compile}"
    fi
    ;;
esac
exec node --import tsx --test --test-concurrency="${REELS_TEST_WORKERS:-2}" "$@"
