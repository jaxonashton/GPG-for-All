#!/bin/bash
# Automated QA, run before every release: npm run qa
# Then do the hand checks in QA.md. Needs Google Chrome and Firefox installed.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

npm test

if [ ! -d test-browser ]; then
  echo "QA INCOMPLETE: the browser tests (test-browser/) aren't on this branch. Merge them before releasing." >&2
  exit 1
fi
for browser in chromium:chrome firefox:firefox; do
  build=${browser%:*}; test=${browser#*:}
  npm run "$build" && npm run "test:$test"
  npm run "$build:compose" && COMPOSE=1 npm run "test:$test"
  npm run "$build:preview" && PREVIEW=1 npm run "test:$test"
done

# Signature checks have their own switch until they are released.
for browser in chromium:chrome firefox:firefox; do
  npm run "${browser%:*}:signatures" && SIGNATURES=1 npm run "test:${browser#*:}"
done

echo
echo "Automated QA passed. Now do the hand checks in QA.md."
