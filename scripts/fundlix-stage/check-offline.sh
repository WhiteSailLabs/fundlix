#!/bin/sh
# Permanent, provider-free regression entrypoint. Never sends or publishes.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo=$(CDPATH= cd -- "$here/../.." && pwd)
if ! python3 -B -c 'import cryptography' >/dev/null 2>&1; then
  printf '%s\n' '{"phase":"offline-tests","code":"PYTHON_CRYPTOGRAPHY_DEPENDENCY_UNAVAILABLE","next":"use-reviewed-test-runtime"}' >&2
  exit 2
fi
(cd "$here" && python3 -B -m unittest -v test_stage_handoff test_stage_run test_stage_host test_rehearse_ci_inputs)
(cd "$repo" && node --test scripts/fundlix-stage/release-flow.test.mjs scripts/fundlix-stage/publish-release.test.mjs scripts/fundlix-stage/release-stage-hook.test.mjs test/release-stage-case-results.test.mjs test/release-render-intent.test.mjs)
