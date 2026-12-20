## Private formal-release launch (#653)

This local launcher is for a **non-root, registered deployment identity**, through
the existing private operations channel or an authorized Tencent console
session. It does not run in public CI and does not create a Tencent connection,
DNS route, SSH credential, token, systemd unit, scheduler, or deployment
supervisor. The public repository only supplies formal release assets and this
portable launcher. Installing it alone does **not** make an existing environment
automatically deployable.

There are two modes. Local `preflight` accepts a private synthetic request and
snapshot. It reads only; it does not fetch packages, invoke a supervisor or
create a deployment intent. This is a fixture rehearsal, not live evidence:

```sh
python3 -B scripts/deploy/promote-hosted-release.py preflight \
  --request "$SYNTHETIC_REQUEST" --snapshot "$SYNTHETIC_SNAPSHOT"
```

Use the managed copy of the launcher under the registered, **non-root**
environment identity. Its only caller-controlled inputs are the environment
and a formal release version, never a policy, path, pin, executable or
environment override. Configure the private operator entrypoint once; a
private dispatch event must not build new command lines or inherit submitted
environment variables:

```sh
# From the fixed operator entrypoint for Stage:
python3 -I -B "$INSTALLED_LAUNCHER" apply --environment stage --version vMAJOR.MINOR.PATCH

# Separately from the fixed production entrypoint after genuine Stage acceptance:
python3 -I -B "$INSTALLED_LAUNCHER" apply --environment production --version vMAJOR.MINOR.PATCH
```

The administrator installs the launcher and its Python sibling under a
root-owned, non-writable tree selected by the host; their root-owned sibling
`apply-registration.json` supplies the fixed binding. It has exactly:
`schema: fundlix-private-managed-deployment@1`, `environment`, `requesterUid`
(the distinct OS identity for this environment), `controlDir` (private mode
0700 owned by that identity, under root-owned non-writable ancestors),
`approvedDir` (root-owned), and `installer` and `supervisor` entries each
containing an absolute, root-owned path and SHA-256. These steps are setup
requirements, not changes made by this launcher. The installer is the
reviewed `install.sh`, not arbitrary code downloaded with a release.

Each environment independently reads an administrator-installed
`approvedDir/vMAJOR.MINOR.PATCH.json`; the root-owned mode 0640/0644 record
has exactly `schema: fundlix-private-approved-release@1`, `tag` (the exact
version with the v-prefix), `tagCommit` (40 lowercase hex), and `identity`
with `schema: fundlix-installed-release@1`, plain numeric `version`,
build `commit`, build `tree`, and `archiveSha256` (64 lowercase hex).
The published tag target may differ from the archive build commit; both are
checked separately. The record and registration contain no secret values.
A matching GitHub tag does not authorize applying it. The trusted supervisor
must separately recognize the approved release and initiating OS identity.

Managed application starts with read-only service/DB inspection and can use
a private lock and temporary downloaded package. There are no service, DB or
intent writes during this preflight. Configuration gaps remain visible without
waking a worker, and a preflight result cannot grant authorization.

**Capability required from the existing supervisor.** Review and register a
client with two fixed verbs, `inspect` and `apply`. It reads one
`fundlix-private-deployment-request@1` JSON object from stdin and outputs bounded
status JSON (no credentials, raw results, private paths or arbitrary errors).
No credential environment is passed to the client. Keep real authorization
at the independent supervisor (e.g. a peer-identified UNIX socket). It must
authorize the actual peer UID for each verb and environment and verify the
exact pins against an independently approved registry. A Stage peer may never
request production writes. Never trust a claimed UID, a path, a digest, or a
local registration supplied by a caller as authority. Do not route public CI
to the supervisor. This patch implements none of the host authentication,
launcher registration, or service adapters.

- `inspect` is read-only. Input is `{schema, release, tagCommit}` and optional
  `observeIntent: {environment, requestId}`. Return
  `fundlix-private-deployment-snapshot@1` with those exact release facts inside
  `profile.release` using the #654 field layout, but `profile.evidence:
  trusted-local-supervisor`; fetched or synthetic profiles must never be
  relabeled as this source. Add `generation` (a daemon-owned opaque 64-hex
  compare-and-set fence); `observedAt` and optional `stageAcceptedAt` (UTC
  `YYYY-MM-DDTHH:MM:SSZ`, null for unknown; preserve the immutable Stage
  acceptance completion time, never refresh it during inspection); and
  `lease: {stage, production}`
  using `single`, `none`, or `unknown`. An optional outstanding-intent readback
  appears as `intent` (null if not verified). A **durably recorded** pre-effect
  CAS rejection may instead supply
  `{environment, requestId, release, tagCommit, state:
  cas-rejected-before-effects}`; an empty ledger is not evidence that no action
  occurred. A disconnected production inventory is unknown and does not require
  distributing the production identity to Stage.
- The readback must independently verify native running Web and Worker
  identities, a live authoritative PostgreSQL Project scheduler lease and
  queue, and the environment-owned configuration/Owner/Project. The existing
  read-only systemd helper alone does **not** establish lease or queue state.
  No process reachable or only one verified process is not a complete pair.
  Stage's acceptance additionally needs the real account login, original
  native answer, actual tool/data returns, and a real scheduled occurrence with
  zero test email. Keep the Web original and scheduled Run references in the
  private adapter, not launcher output; the facts must match the same
  package, Project, DB, configuration and activation. The launcher does not send model requests,
  run a scheduled occurrence or treat qualification from the separate text-only
  release-scoring service as hosted acceptance.
- `apply` gets the same immutable release plus `environment`, `generation`,
  `requestId` and the verified private `verifiedBundle` directory. It must under
  **its own** single-writer fence compare the current preflight generation,
  candidate bytes and environment, including fresh Stage acceptance for
  production, **before any side effect**. It must use that exact already-hashed
  bundle with the existing installer, not rebuild or fetch a substitute;
  consume/install it before returning (the temporary source directory is
  removed after the invocation). Keep the Web/Worker config credential
  delivery on-host. Preserve state and history, and use native Account Web and
  the single existing scheduled Worker. Do not bypass a busy or unknown queue,
  restart an offline/legacy fallback, or create another scheduler.
- The launcher authenticates the public stable Release/tag metadata, compares
  the pinned tar bytes and checksum sidecar before invoking the official
  verifier, and reads the exact archive receipt separately. It aggregates the
  existing #654 diagnostics before any service write, and records an intent
  before submitting `apply`. An exit code does not prove deployment. It
  independently asks the supervisor for the actual running pair. Timeout,
  ambiguous output, or unavailable after-apply readback stays observe-only;
  use the same request and original operation ID to reread. The
  launcher will not issue another deployment for an unknown intent. A positive
  record that the prior CAS never started can permit fresh preflight for that
  same request, while a verified exact running pair can reconcile it.
- Logs are JSON lines with phase/status, environment and expected/actual
  package identity. `awaiting-acceptance` is not green; a production block
  does not block publishing the public release. For offline tests run
  `python3 -B -m unittest discover -s test -p 'deploy_*test.py'`. The offline
  supervisor fixture is not a live integration and does not supply production
  acceptance.
