# Reusable Stage status hook

The host operator may point the release flow's Stage **readback** hook at
`scripts/fundlix-stage/release-stage-hook.mjs`. This reader never launches the
runner. It turns the existing managed runner's durable JSON lines and the
existing case-results adapter's redacted output into the release flow's single
JSON reply. It does not connect to Stage, ask the model, handle credentials or
take a publisher decision. Use the host's already approved Node executable;
if it is not in the launcher PATH, register a fixed host wrapper that execs
that binary with this hook. No candidate can supply the executable.

One-time registration: place a mode-0600 `release-stage-hook.config.json` next
to the installed hook in an operator-controlled, mode-0700 directory. It holds
`{"schema":"fundlix-release-stage-hook@1","snapshotRoot":"<absolute managed Stage snapshot directory>"}`.
The snapshot directory and any version batch subdirectories are owner-only.
The hook takes exactly `{version,candidate,planSha256}` on stdin. The directory
under `snapshotRoot` is the lowercase SHA-256 of the UTF-8 bytes of
`JSON.stringify([version,candidate,planSha256])`. It does not select an old
batch by a global 'latest' file or from a supplied path.

The existing managed ingress/executor (not this hook) places these files in that
protected directory after its normal checks:

- `plan.json`: unchanged frozen plan bytes.
- `stage-run.jsonl`: complete managed runner output including the final blocked,
  waiting, or complete line. Keep its originals/score files under existing
  private Stage control. For an interrupted writer, publish a complete file
  atomically or leave the previous known-good snapshot.
- `case-results.json`: normal redacted output from the case-results adapter.
  Do not expose prompts, originals or provider data to the consumer.

If the transcript and redacted counts differ, re-read matching evidence for the
same Run IDs; do not send them again. A missing transcript with a valid redacted
report is historical readback, not a Stage terminal. A known timeout remains a
timeout, and an unknown dispatch remains unknown. The shell exit from this
hook intentionally stays 0 when it returns a structured wait/block; the
release flow uses the reply's code rather than treating it as success.

**This is not registration or full deployment.** Even a matching
`BATCH_OBSERVED` explicitly returns `releaseEligible:false`. The managed
publisher verifier must independently bind the existing release qualification
policy and approved publication intent to the authentic Stage result. Never
derive approval from this status hook, a local test fixture or the score alone.
The authorized Actions-to-Stage ingress and the owner publication hook are
still separately registered components. No new credential or public hook is
needed for this reader.

Offline check: `node --test scripts/fundlix-stage/release-stage-hook.test.mjs`.
