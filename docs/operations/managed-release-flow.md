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

Each phase emits a redacted diagnostic with stage, time, duration and stable reason. While one executor owns a release, duplicate entrants read or wait. Never move a published tag and never send a second request for a possibly submitted Run. Recover grading from the same saved original. Clean up only regenerable downloads and fixtures when the workflow ends; preserve the dispatch record, observations and original results.

The offline test command uses Python with the established cryptography library and Node. It simulates different versions, different question content, concurrent callers, late originals, unauthorized transitions and remote publication loss. Results from those tests must never feed the live publisher. Adding this source does not by itself register a Stage or GitHub worker or grant permissions.
