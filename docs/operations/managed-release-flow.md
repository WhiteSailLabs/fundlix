# Managed Fundlix release / 受管发版入口

Run the same entry point with a stable version. This source is independent of the model, account, and host filesystem paths. Before enabling writes, register existing, trusted executors once under the release operator's controlled environment.

```sh
node scripts/fundlix-stage/release-flow.mjs VERSION
bash scripts/fundlix-stage/check-offline.sh
```

The runtime supplies `FUNDLIX_RELEASE_EXECUTOR_CONFIG`. It must be an absolute, protected file that identifies three bounded executors: `prepare`, `stage`, and `publish`. Each executor receives JSON on stdin and returns one small JSON status. Commands, credentials and fixed deployment paths never come from a candidate, issue comment, or question.

- **prepare** resolves `release/<version>` using the organization's existing authorized capabilities, verifies CI and the official archive, and produces the original frozen plan and bundle. The planner keeps the three fixed cases, chooses the three reproducible random cases and binds the four release-specific cases before any dispatch. An unavailable or inconsistent batch stops before Stage.
- **stage** is the [managed Stage executor](managed-stage-release-executor.md). It returns the three counts from the protected same-project Run inventory and public Eval originals, retains evidence across timeouts, and distinguishes confirmed unsent from unknown. For release qualification, reconcile any additional acceptance requirement from the existing version scope without claiming a tool ran just because it was named in text. The hook supplies the qualification decision and a byte binding for the resulting release intent, not a self-approved receipt.
- **publish** uses the [existing protected publisher](managed-release-publisher.md). It only accepts the reviewed intent from authenticated Stage evidence and the matching release; it reuses the same PR on retry and verifies the exact GitHub tag, notes and both anonymously downloaded assets before reporting success. CLI npm releases and hosted production changes are separate operations.

Check the controller registration before a release or when the entrypoint
reports that its managed configuration is unavailable:

```sh
node scripts/fundlix-stage/release-flow.mjs VERSION --preflight-only
```

The check only reads the protected controller configuration and examines the
three configured executable paths and timeouts. It never starts a hook,
contacts GitHub or Stage, reads provider credentials, calls a model, or
publishes. It emits one JSON line with the phase, a fixed status code, the next
action, and a timestamp; protected paths, values, and OS error details are
not printed. Exit 2 distinguishes unset configuration
(`MANAGED_EXECUTOR_CONFIG_NOT_SET`), noncanonical, missing, unreadable, unsafe
or malformed files, and an invalid hook in the reported phase
(`MANAGED_EXECUTOR_HOOK_INVALID`). Fix the named check in the existing
registration rather than adding credentials or skipping a phase.
`MANAGED_EXECUTOR_CONFIG_READY` (exit 0) proves registration checks only, not
Stage Project admission, Run inventory, release qualification, or publication.
Use the separately authorized managed Stage preflight to verify the actual
candidate and Stage Project before attempting any Run.

Each phase emits a redacted diagnostic with stage, time, duration and stable reason. While one executor owns a release, duplicate entrants read or wait. Never move a published tag and never send a second request for a possibly submitted Run. Recover grading from the same saved original. Clean up only regenerable downloads and fixtures when the workflow ends; preserve the dispatch record, observations and original results.

The offline test command uses Python with the established cryptography library and Node. It simulates different versions, different question content, concurrent callers, late originals, unauthorized transitions and remote publication loss. Results from those tests must never feed the live publisher. Adding this source does not by itself register a Stage or GitHub worker or grant permissions.

## Rehearse the candidate inputs on an Actions runner

Run this opt-in check after the authorized prepare step collects the actual
Actions ZIP, its extracted tarball, and the frozen plan, projected casebook,
tasks, manifest and questions. The candidate-only input directory contains
`bundle.json` in the release-doctor schema and those referenced files. It
does not include Stage state, run outputs, credentials or an unsent snapshot.
Do not rebuild or rezip the candidate.

```sh
python3 -B scripts/fundlix-stage/rehearse-ci-inputs.py \
  --evidence-dir "$CANDIDATE_INPUTS" \
  --candidate-sha "$VERIFIED_CANDIDATE_SHA" \
  --actions-zip-sha256 "$VERIFIED_ACTIONS_ARTIFACT_DIGEST" \
  --frozen-plan-sha256 "$FROZEN_PLAN_SHA256"
```

Supply the candidate commit and the ZIP digest (bare hex, without the
`sha256:` prefix) from the trusted GitHub ref/artifact readback, and the
plan digest from the authorized freeze step, not by copying values out of the
untrusted bundle under review. The command needs Python only and can run
without networking or any model/production secrets. It never executes the
tarball. It reuses the release doctor's checks for the three same-commit CI
records, ZIP/tar checksums, and the exact 3+3+4 case/Run/prompt bindings; it
also verifies the tarball's embedded candidate receipt.

Exit 0 emits a deterministic `REHEARSED` JSON result with verified candidate,
archive, tar, plan and casebook digests. Exit 2 emits `BLOCKED` and a stable
reason without any input values or paths. The single check tally counts the
candidate bundle, not cases or model requests. The `liveCounts` fields are
always null. This does not independently authenticate the inbound CI record,
recompute selection from the full public bank, validate a Stage installation,
or satisfy the true Eval, deployment, or publication gates. Keep the existing
freeze, Stage and publisher verifiers in place; no workflow or publisher
automatically consumes this report.

## From the stable archive to production / 正式包上线

The controller ends at publication. Follow the [production rollout](../release-workflow.md#production-server-rollout-after-a-stable-release) after the stable archive passes Stage. One owner Issue triggers a fresh production check and an automatic handoff. Inspect the three operations under the same Issue before reporting the result.

正式包通过预发验收后，所有者在受管私仓新建一条空正文、无标签的 `/production vX.Y.Z` Issue。工作流自动执行发布检查、生产预检和交接，不再单独放行。核对实际运行的双角色、包摘要、唯一租约和入口。独立预检只用于诊断，结果不明时只追查原请求。
