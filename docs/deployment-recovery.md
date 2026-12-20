# Open ETF Agent: one release artifact, two configurations

**Contract:** Stage and production consume the identical reviewed artifact SHA-256
from an immutable release tag/commit. Publish the artifact once; do not rerun the
build on either host or apply executable overlays after unpacking. The host
records the source commit, artifact SHA-256 and revision of its non-secret
configuration manifest. Environment-specific config, credentials, routing and
state stay outside the release directory.

## Prepare and promote

1. Check out the approved release from Git. Build on the target CPU/OS (and
   compatible libc), using pinned Node and lockfile. Invoke
   `build-open-release.sh CHECKOUT COMMIT TREE NEW_OUTPUT_DIR`. The script
   builds from Git's committed tree, not the worktree, and writes the artifact,
   SHA-256, and a source/toolchain receipt. For the v1.0.4 baseline use
   `a61717b9a2ff004ebc5f6e0f457f10147efc9e84` and
   `eab720a3e9184a233abfaf03c7f3b9d331ab28c3`.
2. Keep deployment scripts, service/unit templates and a non-secret config schema
   under review in Git. For owner-only deployment code or private adapters use
   the private infrastructure repository; Git for this contract can be the
   public source ref plus a separately pinned private release/build manifest.
   Never copy deployed overlay files, logs, user data or credential values into
   the public repository. If private code is required, include it in the same
   reviewed release artifact for both environments; environment flags switch it
   on or off.
3. Verify the artifact digest against the trusted release record; unpack into a
   fresh immutable release directory. Put app files under a non-writable tree
   accessible to the service account (e.g. root-owned directory with group
   read/traverse), secrets at restricted modes, and writable state separately.
   Under the actual systemd service identity, check directory traversal,
   readable entrypoint and runtime, readable config, and writable state before
   restarting. Do not recursively relax permissions on the credentials or data.
4. Activate Stage first using an atomically replaced `current` symlink or
   equivalent platform release pointer. Verify live runtime commit/digest using
   the deploy receipt and resolved process entrypoint; confirm service starts,
   authenticated UI/CLI result reaches a useful terminal answer, and relevant
   changed paths are tested. Verify Stage jobs/observability use Stage state and
   recipients. When approved, promote that **same digest** to production and
   confirm health and artifact identity there. Record both results in the
   server-side release manifest. Keep the prior digest and its config revision.
5. If code startup/smoke fails, restore the last known-good artifact pointer and
   config pair. Database migration is a separate decision: keep a pre-migration
   snapshot and recovery plan; do not start an older process against a newer
   schema unless its compatibility was checked.

### Obtain a candidate archive without rebuilding it on a server

A source change on `release/<version>` runs **Clean Agent and Workspace Quickstart**
for that candidate commit. A maintainer can rerun the same branch workflow
manually if needed before qualification. The existing Linux x64 / Node
26.15.1 lane builds and tests one distribution. Its Actions artifact
`fundlix-release-linux-x64-<commit>` contains only
`fundlix-linux-x64.tar.gz` and `SHA256SUMS`. The tarball is the unchanged
output of the reviewed builder, not a second build. Record the run/artifact
IDs and check the tarball digest against the checksum; the Actions ZIP
digest is a different value. Stage should consume this exact archive.

This candidate artifact is not a public Release download and does not
automatically deploy or authorize publication. Promote those exact bytes,
not a fresh build of the official tag; the tag may add release metadata
to the tested commit. Do not point external users to a curl install until
both files are present under the official release's Assets and a fresh
download verifies the same tarball digest.

The operator-only launcher contract and dry-run guidance are in [Private formal
release launch](./private-release-launch.md). This does not register an
existing supervisor or operate a target cloud environment.

### Hosted promotion rehearsal (#653)

`install.sh --verify-only --version vX.Y.Z` and the ordinary no-sudo
installation check the official package. Installed `bin/fundlix --release-info
--json` gives version, commit, tree, and archive digest. That is the package's
recorded identity, not proof of the running services. Likewise, the existing
deployment doctor's loopback HTTP check is reachability only; its
`serviceVersion: null` must not be converted into a green version readback.

```sh
python3 -B scripts/deploy/rehearse-open-release.py --hosted-profile "$SYNTHETIC_PROFILE"
python3 -B -m unittest discover -s test -p deploy_rehearsal_test.py
```

This mode is deliberately synthetic-only and has no service, network, model,
email or database side effects. The schema's fixtures in
`test/deploy_rehearsal_test.py` exercise the same package identity across Stage
and production; two distinct environment bindings; a separate live Web and
scheduled Worker with one observed scheduler; and attached Stage login, native
answer, independently observed tool/data returns and a no-email scheduled
execution. The acceptance facts are pinned to the Stage configuration, Project,
database, observed activation and full package identity. A wrong or missing fact
does not produce a production-ready result. The CLI exposes no binding values
or raw answer. A local synthetic result neither authenticates the source nor
authorizes a real deployment.

For the eventual live path, one existing environment-owned supervisor must
hold the single-writer fence and supply a scoped, current observation from the
two actual processes and the PostgreSQL scheduler/queue. A differing digest,
missing configuration or second scheduler blocks the operation. For an
unresolved attempt, reobserve that deployment; do not issue another stop/start
or move the install pointer based on an empty or partial report. A complete
readback of the same version and digest by both roles can reconcile the
attempt. Neither an offline launcher nor an automatic downgrade is a hosted
fallback. Keep the old scratch-reader rollback drill separate: it is not the
hosted deployment executor. A production blocker does not revoke a qualified
public release.

Reuse the packaged Account Web entry (`dist/src/account-cli.mjs serve --config`)
and the separate `dist/src/gui-cli.mjs --role scheduled-worker` on the bound
existing Project and live configuration. The Worker already acquires a
Project-scoped PostgreSQL advisory lease and stops on lost leadership. The
host's registered supervisor, not the build job or this script, must map and
verify the existing units, stop/disable the legacy scheduler, activate exactly
one replacement, and read back each process's version and digest. Do not stop a
healthy legacy instance until the replacement archive has been verified and
installed and the queue's state has been confirmed. There is no unit or
permission change bundled in the rehearsal.

### Check the authorized OpenBao configuration before any hosted write

The existing trusted local inventory collector, not a release bundle, must
produce a status-only preflight for the exact environment, approved package
and environment binding. Do this before stopping, enabling or starting any
service; check it again if an interrupted operation is being inspected. The
synthetic `fundlix-hosted-deployment-rehearsal@3` profile exercises this
ordering, but is not a credential reader or a live deployment authorization.
The existing per-environment `code` and `next` show the first blocker;
`configurationDiagnostics.stage` and `configurationDiagnostics.production`
report all independently verified setup blockers in fixed order, even if
Stage acceptance itself is incomplete. Only selected feature slots are
inspected. An untrusted or unbound inventory produces a single safe reason
instead of reading its role or slot statuses.

The operator's policy selects the features for Web and Worker independently.
Both need their registered native model route in the correct environment.
Check the model slot and the existing Owner, Project and role bindings
separately. Require Wind, paid search or mail only for a role using it. An
inventory slot can be verified present, explicitly missing, empty, in the
wrong environment or not verified as readable. Absence of an inventory row
or a denied read is not proof that a slot is missing. A named blocked code
and safe next step distinguish these situations; no raw values, paths, actual
OpenBao role names, tokens or credential fingerprints belong in the output.
Presence does not prove a successful live model, tool or mail call.

Bind the status snapshot's `selection` to the current approved feature and
parity policy, and use `kvSelectionRevision` as a non-secret generation based
on selected KV **metadata revisions**, never on values or a reusable value
hash. If those revisions, the required selection, or the actual environment
configuration binding changes, read again with the same authorized identity
before acting; old status or comparison evidence cannot clear the blocker.

Where the owner has explicitly approved parity for selected **business KV**
entries, compare their key names and values only inside the existing trusted
server process. Read only the approved aliases, use verified non-empty bytes,
and return only `match`, `mismatch` or `unknown`; do not record values or
hashes of values. A mismatch or unknown blocks that environment's rollout
when parity is required. This is a check, not a copy or sync operation.
Authentication identities, policies, tokens and environment-specific service
bindings are not parity entries and remain separate. If the existing collector
cannot check the required scope, report the blocked phase rather than adding
permissions, using a different environment, or attempting the cutover.

### Observe the two registered systemd processes without changing them

The fixed hosted supervisor can run this under its **existing** identity:

```sh
python3 -B scripts/deploy/read-hosted-systemd.py "$PRIVATE_ENVIRONMENT_REGISTRATION"
```

Supply one mode-0600 registration per environment, owned by that reader or
root. Use `schema: fundlix-hosted-systemd-registration@1`, `environment`
(`stage` or `production`), `manager` (`system` or the reader's own `user` manager),
canonical absolute `packageRoot` (the concrete version directory, not
`current`) and `node` paths, and the approved installed launcher's
`--release-info --json` output as `identity`. At verified installation record
`receiptSha256` for `release.receipt` and `launcherSha256` for `bin/fundlix`.
Set `units.web` and `units.worker` to the actual distinct unit IDs and
non-root service UID, with the packaged entry file checksum in `entrySha256`
(Account CLI for Web, GUI scheduled-worker CLI for Worker). Each unit object
has exactly `name`, `uid` and `entrySha256`. Keep this register private and
separate from the candidate, service credentials and public CI. Do not add
permissions or fall back to another identity when observation is unavailable.

The adapter issues only allowlisted `systemctl show` queries. It pairs the
running MainPID with its Linux start time and exact cgroup-v2 unit membership,
then verifies the UID, pinned Node/entry role and actual package directory
against the registered archive metadata. It reads the same unit and process
again to detect replacement during observation. It does not execute the
installed launcher or read process environment variables. Output contains
only redacted per-role state, enablement and verified version/archive digest;
an inaccessible or ambiguous process is `unknown`, not stopped or up. Exit 0
means both role observations are definite (including stopped); it is not a
health or promotion verdict. `schedulerLease` is always `unknown` here.

Before an owner-authorized activation, retain this readback and use the
existing supervisor's independent read-only PostgreSQL lease/queue check.
If either role or the lease is unknown, reobserve the same deployment and do
not stop or retry it. After any guarded stop/start, read back again and verify
one real Worker lease, authenticated Stage behavior, durable data and a
no-email scheduled result before requesting production promotion. This script
does not probe the database, provider or email and does not stop, enable or
restart any service.

## Fresh-host recovery

- Restore infrastructure from pinned templates: OS/architecture, Node,
  systemd/reverse proxy, certificates/DNS bindings, service user and capabilities.
- Restore the approved environment config and separately recover credentials
  from the authorized secret store. Check references without printing values.
- Restore backups into an isolated target: database/schema, scheduler state and
  send/deduplication ledger, and any user-approved file/object data. If both
  environments share a database service, provision different database/roles or
  equivalently strong state isolation. Never point Stage at production-owned data
  or live recipients. Keep scheduler and mail sending disabled until validation.
- Reinstall the approved digest (or rebuild from its pinned manifest if artifacts
  are lost), check restore completeness on representative data, then enable jobs
  only once ownership and idempotency have been verified. Record recovered
  artifact/config/backup IDs, elapsed time and the backup's age. A file-free
  synthetic build smoke does not demonstrate data restoration or delivery.
- Using the exact approved app and configuration revisions, first verify in
  isolation that old saved bodies can be read back and that representative jobs
  retain their owner, scheduled occurrence and send/deduplication state after
  restart. Disable outbound delivery or redirect it to a test sink; the test
  must not send to real recipients. For a PostgreSQL Workspace, take a paired
  snapshot of the database and the **entire** persistent project directory while
  writers are quiesced. Restore all three original outboxes: `scheduled-email/`,
  `daily-digest-email/`, and `scheduled-brief-copy-email/`. Verify cold readback
  of saved reports and the accepted/unknown delivery states without sending,
  recharging, or redispatching. Audit the same file/code digest before and after.
- If the optional copy outbox is missing or unreadable after restore, leave copy
  delivery off and reconcile the missing ledger. Do not infer that a message
  was never sent. Enable optional copies only ahead of a confirmed future slot,
  after validating the original publication, the bound primary’s definite
  disposition (accepted or not dispatched), and current consent. Hold the copy
  when the primary outcome or delivery binding cannot be verified.
  See [PG Daily Watch cutover](hosted-project-postgres.md#daily-watch-and-digest-cutover).

## Check environment parity before adopting this release procedure

Compare the effective Stage and production executables against the tracked
source pins. If either environment still uses local executable changes, port
them to an authorized source repository and include those reviewed modules in
the same release artifact. Do not assume a working hosted environment can be
recovered from Git while a server-only code delta is still present.

When an internal Runtime or Session module moves, review the combined hosted
source before packaging. Carry the canonical imports into the hosted build
alongside its existing behavior. Smoke-test the unpacked entry points with a
closed import graph, then verify restart and readback in Stage using the exact
candidate artifact. Do not mix older Runtime/Session files with a newer package;
roll back by switching to the entire prior artifact, which keeps its own paths.

## Service template and rollback details

Use the adjacent service example as an infra-repository template, not a drop-in
replacement for the existing service. Keep code and the pinned Node binary in
service-readable non-home paths so `ProtectHome=yes` does not hide them. If an
input must be exposed, bind only that reviewed path read-only; prefer a dedicated
non-home publication path rather than weakening isolation for an entire home.
The service account still needs read/traverse permission on source and target.
Keep each environment's config/credential source separate. `LoadCredential`
passes a read-only credential path to the process, not the value via a command
line or checked-in environment file. If a provider still requires an environment
variable, use a reviewed adapter to read that individual credential file and
supply only the expected variable to the process, without logging it. Confirm
the public CLI's actual config and authentication contract before enabling live
operations; the example is not a complete provider or scheduler configuration.
Restore optional keys only for configured profiles. The launcher maps
`openai-backup.key`, `gemini-free.key`, and `yuanbao-search.key` to their
respective environment variables. A Gemini-enabled live configuration requires
both the mounted Gemini key and `ETF_GUI_GEMINI_FREE_PROJECT_VERIFIED=1`. Set
the latter only after an operator verifies the key belongs to the intended free
tier project; do not infer it from the presence of a key. Include a negative
startup check with the attestation missing and a positive credential contract
check on an isolated service without dispatching a live request.

Check the Node binary used by both service revisions and the receipts for both
artifacts before promotion. The release and rollback pin is **26.15.1**. If the
previous artifact or service unit requires an older runtime, stop and qualify a
compatible fallback on the pinned version first. After each restart verify the
running version privately and reopen the saved report against its original digest.

Before promotion save the old resolved `current` symlink, expected digest,
config revision and health command. Flip the symlink with a rename on the same
filesystem, restart the service and check readiness against the expected build.
On activation failure, atomically restore the old pointer/config revision and
restart, then verify health again. Keep service-unit rollback separate from
application rollback: reinstall the previous managed unit revision and
daemon-reload only if the current unit itself changed. Never run two schedulers
against the same state during a restore drill.

## Recorded clean-room checks (2026-11-27)

- Public tag `v1.0.4`, `a61717b`: two clean archive builds with the same
  toolchain yielded byte-identical archives. Standalone unpack passed the offline
  fixture CLI and localhost GUI shell/workspace HTTP smoke.
- Later pinned Git main `f53bbc8c8e5427078e89d6af67a0bdb059316374`
  (tree `1cf311c378d67136775da20d46c493cbc804229e`, manifest version `1.0.4`):
  clean build with Node 26.11.1/npm 11.20.0 on Linux x64, artifact SHA-256
  `04863783aff94b15d845d97c2cbf7f505f2718decfb4f19b401abe8c21aa5812`;
  checksum verified after build. Fresh unpack passed deterministic CLI
  4/4 and GUI `/` and `/api/workspace` HTTP 200 on isolated fixture state.
  The digest identifies this audit artifact, not what was previously deployed.
- These checks do not verify PostgreSQL restoration, actual systemd startup,
  scheduler recovery, or outbound delivery.

## Isolated activation and recovery rehearsal

Use a disposable Linux workspace with GNU tar, the build recipe's pinned Node,
npm, and Python 3.12 or newer. Choose distinct approved Git commits for the
previous release and candidate. Use `scripts/deploy/build-open-release.sh` for
each with its expected Git tree and a fresh output directory. Record their
SHA-256 values at build approval. Verify a rebuild by building the candidate
again in a separate empty directory and comparing the two archive digests.

Run the following from the checkout containing the rehearsal script. Supply the
commit, tree and archive digest recorded for each input.

```sh
python3 scripts/deploy/rehearse-open-release.py \
  --previous "$previous_archive" "$previous_commit" "$previous_tree" "$previous_sha256" \
  --candidate "$candidate_archive" "$candidate_commit" "$candidate_tree" "$candidate_sha256"
```

The rehearsal verifies the archive digest, embedded commit and tree, lockfile
hash, Node version and target platform before launching either release. It
opens two separate temporary fixture directories, creates a synthetic saved
report in each with the public CLI, and runs its read-only HTTP reader on
loopback. A healthy activation must return the expected report bytes and
ETag. Each local release pointer selects an artifact and a config revision in
one rename. An intentionally uninitialized run directory makes the candidate
reader refuse startup. The rehearsal restores and checks the last healthy
artifact/config pair. It also sends SIGKILL to an isolated controller after
that process switches the binding and before it can acknowledge health. A
separate process reads the pending activation from disk, restores the last
healthy binding and verifies the saved report. Finally the rehearsal activates
the same candidate digest against both configurations and starts fresh reader
processes to check their persisted bindings. Only source pins, digests, toolchain and aggregate checks appear in
the resulting JSON. The temporary workspace is removed on exit.

This exercise covers the public, provider-free process. Hosted unit and
credential bindings, production routing, schedules and database promotion
retain their own operator acceptance steps.
