# Runtime Verify shards

The hosted Verify workflow partitions exactly `test/*.test.mjs`, the same
top-level glob as `npm test`. Each shard has a fresh checkout and keeps Node's
file concurrency at 1 because several CLI tests rebuild the shared `dist/`
tree. The `runtime` check succeeds only when every shard succeeds. Ordinary
`npm test` remains serial and unchanged.

The weight file contains observed wall time per file, rounded in milliseconds.
Slow files are assigned first to the lightest shard. New files still run using
a fallback weight. Deleted files' weights do not schedule a test.

To refresh the weights, collect one complete run on the pinned Node release
after installing and building, with no real provider or database configured:

```sh
node --test --test-concurrency=1 \
  --test-reporter=./scripts/ci/runtime-suite-timing.mjs --test-reporter-destination=runtime-timing.jsonl \
  --test-reporter=spec --test-reporter-destination=stdout test/*.test.mjs
```

Create `runtime-suite-weights.json` from the timing rows' `path` and
`milliseconds` fields, sorted by path. Verify that the rows list the same test
files as the complete suite with no duplicates. Compare actual GitHub job
durations and test totals to the previous serial run; predicted shard loads
and one-machine pilot timings do not measure hosted CI wall time.

## Contributor replies

The starter-issue bot handles an explicit `/claim` without changing who qualifies
or how starter slots are replenished. It confirms a claim only after the existing
assignment checks pass. When it cannot confirm, it can reply with the current next
step: wait for review, resolve an existing claim, or choose another issue.

An external contributor's PR targeting `main` can get one receipt on opening
or becoming ready for review, and one thank-you after the API confirms it merged.
An explicit same-repository issue reference (or a structured `FLX-123:` title)
must resolve to a real issue. A `Refs` or `Partial` reference never counts as
closing the issue. A closed but unmerged PR does not get a merge reply. A merge
reply attributes an issue closure only when GitHub's latest close event explicitly
identifies this exact pull request. A later close time on its own proves nothing;
an unavailable, partial or conflicting timeline is shown only as related follow-up.

Privileged jobs use only the trusted default-branch checkout and public GitHub
metadata. They never run the fork's code, install its dependencies, change
permissions, or repost past conversations. A serial queue and trusted comment
markers suppress duplicate events. An uncertain comment write is read back
once and is never retried blindly. Unavailable or truncated metadata is not
treated as evidence. This workflow does not create issues or replenish slots.

The [public repository event policy](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target#default-policy-for-pull_request_target)
stays enabled. The zero-permission Contributor pull signal runs a no-op on PR
open, ready and close. The default branch handles only its first
[`workflow_run.requested`](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run)
notification. It consumes no output, artifacts, caches or PR code. Both manual
reruns and signals over 30 minutes old are ignored. If GitHub supplies no PR
association, the commit API must identify exactly one matching source repository,
branch, SHA and main base. The live PR must still match. Opening, ready or merge
must be independently confirmed within two minutes before the signal. Missing
metadata, stale events, conflicts or pending fork approval can suppress a reply.
Do not replay historic events to test this workflow.

Run the offline cases with:

```sh
node --test scripts/ci/claim-intake.test.mjs scripts/ci/contributor-lifecycle.test.mjs
```
