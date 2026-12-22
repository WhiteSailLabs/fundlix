# Freeze the next release’s evaluation questions


## Release branch workflow

1. Assemble the vetted changes on a normal integration branch. Align `package.json`, the top-level and root-package versions in `package-lock.json`, and the inputs that generate the CLI version metadata. Once those agree with the intended version, cut `release/<version>` from that exact reviewed commit and tree. Keep unrelated development on `main`.
2. After the cut, keep candidate fixes and provider-free verification on the release branch. Freeze the exact branch HEAD as the Stage candidate. Its push starts the read-only `Verify` workflow (version/documentation alignment, formatting, lint, native build and runtime shards) and, for changes covered by the Compose path filters, the image tryout. Before any model call, confirm successful applicable runs for the exact SHA and the `release/<version>` ref, not a PR merge simulation or another candidate. A missing, cancelled or failed required check is not a pass. Prepare an independent PostgreSQL project and the immutable tiered batch (historical batches used 3+3+4), checking the installed preflight tool and that no case is reserved. Do not make authenticated provider requests during preflight. If the candidate changes, preserve old answers and qualify only the new, explicitly bound candidate. Do not substitute `main` for it.
3. Open a publication-only PR into the release branch with `publish`, `version`, `notes`, and the Stage-tested `candidateSha` in `.github/release.json`. Update only the two bilingual recent-release lists to name the new release, and keep the tested candidate at the target tip until the owner merges. The publisher runs the existing qualification workflows and requires all other bytes, including the rest of both READMEs, to match the tested first parent.
4. Verify the public GitHub Release and its immutable tag. Only then merge the release branch back into `main` (preserve its ancestry and concurrent main changes). The main workflow verifies the published tag is in the back-merge and does not publish it again.

先在普通集成分支确认纳入的改动，对齐包版本、锁文件的顶层和根包版本，以及生成 CLI 版本信息的输入，再从审过的确切提交切出 `release/<版本>`。切分支后，候选修复和无模型验收都留在该分支。核对正式 Release 和 tag 后再合回 `main`，保留同期改动，不重复发版。

An operator can also [run the optional provider-free rehearsal](#optional-provider-free-rehearsal) as a local diagnostic. It does not change the release workflow or Stage admission.

This first slice of [#499](https://github.com/hpoenixf/fundlix/issues/499) builds or verifies a **local, offline planning artifact**. It does not run Fundlix, score an answer, authenticate GitHub PR/Issue links, gate publication, or change the existing publisher's opt-in schema. A verified plan is not release qualification.

## Inputs and commands

Use the previous official stable tag and the candidate's full commit from a complete local Fundlix checkout. For Eval use the public [pinned source](https://github.com/hpoenixf/fundlix-eval/tree/5d5c7f2f83ba06f8aa537e71c360c398e110284a), already available locally. Both selector module files are byte-pinned and only that verified code is loaded. No dependencies or network are needed by this tool.

### New managed requests: version 3

Freeze the question count **before** dispatch. New requests use
`fundlix-release-preflight-request@3`; the resulting
`fundlix-release-preflight-plan@3` always names its integer `questionCount`.
Choose by shipped behavior, never by the previous score or remaining budget.

| Actual scope | Questions (fixed / seeded / change) | Required qualified |
| --- | ---: | ---: |
| Small low-risk change, explicitly selected | 10 (3 / 3 / 4) | 9 |
| Ordinary release; request omits `questionCount` | 20 (5 / 5 / 10) | 18 |
| Major version or high-impact behavior, e.g. authorization or migrations | 30 (6 / 6 / 18) | 27 |

Every row must have one independently captured original tied to its own Run in the same batch.
An unknown, missing score, blocked/red-line verdict or runtime/process failure is **never**
one of the ordinary quality misses allowed by 90%. Keep incomplete and failed receipts; do
not switch tiers after freezing. The public planner is offline and cannot prove a live run.

The layout and field types below still apply, except that the seeded pool must
have at least the selected number of eligible cases, and `changes` must contain
exactly the third column of the split. Fixed controls grow by adding
`career-buffer`, `allocation-drift`, then `corrected-source` from the pinned
public Eval bank. At the 30 tier, supply a larger versioned seeded bank as well;
do not recycle a selected prompt under a second ID. Keep the additions and
rubrics in the reviewed bank; only the question file reaches the model.

The planner writes `changeCoverage` from the exact first-parent range.
For a release rollup that preserves candidate version metadata, it verifies
both Git parents, the unique merge base, and the specific allowed differences
against the merged main tip before attributing the original mainline PRs.
Unmerged/future main commits are never eligible; a runtime difference
introduced by the merge is not silently attributed to a PR. For a
shipped runtime PR, it lists the selected case IDs, or candidate test paths.
When a pre-existing deterministic test covers a commit, include
`coverageEvidence: [{commit, path, testPath}]` in the same reviewed request.
The change must touch the named path, and the candidate must contain the test.
A path is traceability, **not** proof that CI passed. The existing scope
review joins these references with verified PR numbers; no second approval is
needed. For small fixes, multiple change cases can test distinct boundaries of
the same commit. Never repeat the same prompt to fill a tier.

### Historical v2 requests and receipts

The request uses `fundlix-release-preflight-request@2` and these fields:

| Field                                    | Required value                                                                                                                                                                                                                      |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`, `previousTag`, `candidateSha` | Proposed stable version, previous `vX.Y.Z` tag, and full candidate SHA. The baseline's package must match its tag. The candidate package may still carry the baseline version, or already carry the proposed version.               |
| `poolVersion`, `seed`, `poolCaseIds`     | Versioned public pool label, a seed committed before dispatch, and at least three eligible distinct IDs. Exclude the fixed and change cases.                                                                                        |
| `changes`                                | Exactly four distinct objects with `caseId`, full first-parent `commit`, repo-relative changed `path`, and a concise observable `assertion`. A path must be changed by the specified commit and still appear in the final net diff. |
| `maxRequestsPerVersion`                   | Defaults to 200 for new plans. Keep an explicitly frozen historic value unchanged. |

The casebook uses the public Eval casebook schema. Every eligible case uses rubric v2's single optional terminal Chinese full stop. The same three fundamentals (`lantern-envelope`, `asof-stale`, `missing-holdings`) must keep their pinned public v2 IDs, prompt contents and rubric contents. The three pool draws use Eval's existing deterministic selection, not a new randomizer.

```sh
# Use absolute paths; PLAN must not already exist.
(umask 077; set -C; node scripts/release-preflight-plan.mjs build \
  "$FUNDLIX_CHECKOUT" "$PINNED_EVAL_CHECKOUT" "$REQUEST" "$CASEBOOK" > "$PLAN")
node scripts/release-preflight-plan.mjs verify \
  "$FUNDLIX_CHECKOUT" "$PINNED_EVAL_CHECKOUT" "$REQUEST" "$CASEBOOK" "$PLAN"
```

The plan binds the previous tag and its commit, candidate commit/tree, exact casebook bytes, deterministic draw, and ten IDs with question/rubric hashes. Review and retain it before dispatch; the tool cannot prove when someone froze it. Do not replace a failed case, change the seed after seeing answers, or treat this tool as authority to call a provider. New plans fix Astra, the 200-request per-version ceiling, and one request per case in the ten-case batch, not 200 dispatches. If a historic request omitted the former default of 100, `verify`, `prepare-native` and the local rehearsal can still reproduce its canonical frozen bytes without rewriting any input or establishing that plan's age.

The previous stable tag normally appears directly in bounded first-parent history. A back-merge can act as a baseline only when it has exactly two parents and its second parent is the exact previous stable tag. An identical tree adds no release changes. When concurrent main work makes the trees differ, the tool verifies the committed tree path by path against the only conflict-free three-way result from the unique common base on main's bounded first-parent chain. It permits disjoint paths, identical edits, and disjoint edits within one ordinary text file only when Git reproduces the exact merged bytes from the three committed blobs. It keeps the original main commits for PR attribution and excludes the mechanical back-merge. Genuine conflicts, binary or mode changes that require reconciliation, missing or ambiguous ancestry, and a result that differs from the committed tree fail closed. Same-file reconciliation requires a local Git with `merge-file --object-id`; unsupported versions do not accept the merge. Neither path lookup nor this proof replaces exact candidate checks.

A path/commit check demonstrates traceability, not that the test assertion captures the change's behavior. The reviewer still checks the roadmap, actual behavior, and the separately verified PR/Issue index. Changes that land through squash/merge are bound to their actual first-parent commit, not a side-branch SHA. Do not conflate this `fundlix-release-preflight-plan@2` artifact with the publisher's existing fixed `fundlix-eval-release-plan@1` gate.

## A reviewed site-only resolution in a normal back-merge PR

Ordinary history needs no exception. Some owner-approved back-merges use a
resolution merge with parents `[previous main, official stable tag]`, then an
ordinary GitHub PR merge with parents `[previous main, resolution merge]`.
This is a valid boundary only when the two merges have the **same complete
tree**, the inner second parent is the **exact official stable tag commit**,
and there is exactly one such boundary. An arbitrary side branch, another
wrapping layer, a moved tag or an ambiguous merge base is not supported.

A trusted release operator independently reads the current official stable
tag and the merged PR (including merge actor, parents and tree) using existing
GitHub access, and reviews each conflict resolution **against all four blobs**.
Record `schema: fundlix-reviewed-backmerge-anchor@1`, `stableRef` (for example
`refs/tags/v2.0.0`), `stableCommit`, `candidateSha`, `outer` (actual PR merge),
`inner` (resolution merge), `main` (their common first parent), `mergeBase`,
numeric `pullRequest`, and `conflicts`. A conflict has `path`, `base`,
`main`, `stable` and `resolved`, each identity in the format
`100644 blob <40-character Git object ID>`. Only actual content conflicts in
the public site's `docs-site/build.mjs` or the static presentation files in
`docs-site/public/` qualify. Every other path must match the computed
three-way result exactly. No conflict allowance exists for runtime, package,
dependency, credential, CI or publication files. Extra approvals fail.

Keep the independently approved review outside the checkout in an operator-owned
private directory with a mode-0600 file, alongside other release qualification
inputs. Pass it as a trailing `--reviewed-backmerge /absolute/private/review.json`
to `build`, `verify`, `prepare-native`, the optional provider-free rehearsal
and the separate scope `notes` command. Do not put it in the question request,
a candidate artifact, or a PR-supplied file. The tool checks graph, path, blob
and file-custody consistency; it does not authenticate the reviewer, prove
that the remote ref was read, approve Markdown or site code, grant access to
Stage, or authorize publication. The unchanged plan still binds the exact
stable commit and candidate tree; retain the separate review for all rechecks.
Neither merge is attributed as new work.

## Prepare an opt-in native Eval batch

After freezing the plan, use the **same full question bank bytes** to prepare a new private batch. The tool re-verifies the plan and each case prompt and rubric, then copies only its selected cases in plan order. `tasks.casebookSha256` is the digest of the projected `release-casebook.json`, not of the complete source bank. It also creates the pre-bound `manifest.json`, question files and an empty `reports/` directory. The manifest appears last; this command never submits a question or grades anything.

```sh
node scripts/release-preflight-plan.mjs prepare-native \
  "$FUNDLIX_CHECKOUT" "$PINNED_EVAL_CHECKOUT" "$REQUEST" "$CASEBOOK" "$PLAN" \
  "$NEW_PRIVATE_BATCH" "$UNIQUE_RUN_PREFIX"
node "$OBSERVER_CHECKOUT/integrations/observe.mjs" once "$NEW_PRIVATE_BATCH" \
  --casebook release-casebook.json
```

Use an observer build supporting `--casebook` ([Eval #49](https://github.com/hpoenixf/fundlix-eval/pull/49)); substitute `watch` for `once` to score originals as they arrive. With the [opt-in CLI handoff](https://github.com/hpoenixf/fundlix/pull/500), the operator can add `--eval-batch "$NEW_PRIVATE_BATCH"` to an already authorized submission or to `run report` when reading back that same Run. Use only each task's original `runId` and verbatim question file. Do not resubmit a question to fill in a report. The observer's answer verification and offline score do not read provider billing or change the ten-case denominator. No commands here grant spending, permit file sharing, operate on archived batches, or change the fixed-casebook publisher gate.

## Provider-free verification

```sh
node --test test/release-preflight-plan.test.mjs
FUNDLIX_PREFLIGHT_TEST_EVAL="$PINNED_EVAL_CHECKOUT" \
  node --test test/release-preflight-plan.test.mjs
```

The second command additionally exercises generation and byte-identical verification through the CLI with officially pinned Eval bytes and local synthetic Git/data fixtures. The Eval checkout supplies its public `examples/native/v1.4-cli-cases-v2.json` example for those tests. To also exercise the producer and observer against one synthetic report, point `FUNDLIX_PREFLIGHT_TEST_HANDOFF` at the reviewed CLI `eval-handoff.mts` and `FUNDLIX_PREFLIGHT_TEST_OBSERVER` at a reviewed Eval `integrations/observe.mjs` with `--casebook` enabled. These optional tests do not call the answering model.

## Optional provider-free rehearsal

`release-preflight-rehearse.mjs` runs the exact projected ten with the pinned public Evaluator and Observer. It does not call a model, access a credential, provision a database, claim a Run, or publish anything. Run it only when an operator wants to inspect the frozen samples. No CI, Stage admission or publisher step requires or consumes its output. The runner copies only byte-verified Eval code into a temporary local directory. Its fake native originals and scores use `sourceType: synthetic-fixture` and never enter the live batch or denominator.

Inputs are the same frozen plan, request, and complete bank used by `prepare-native`, plus the fixture file, authorized upstream ref readback, the exact Linux archive from the verified candidate build, its independently observed SHA-256, a fresh extraction of that archive, and a dedicated absolute scratch directory **outside** the candidate, extraction and two Eval checkouts. The candidate checkout must be clean and its HEAD, tree, and package version must match the plan. Although `build` can prepare a planning artifact before the version bump, this optional audit rejects an installed package whose version does not match the plan.

1. Obtain raw, fresh `git ls-remote --exit-code origin refs/heads/release/$VERSION` stdout through the already-authorized GitHub route. Save the one tab-delimited line verbatim. The offline command verifies that the observed ref and commit match the plan; it does not contact GitHub, prove the age or origin of a caller-supplied file, or replace the release workflow’s own ref checks.
2. Use the [selector commit](https://github.com/hpoenixf/fundlix-eval/tree/5d5c7f2f83ba06f8aa537e71c360c398e110284a) already pinned by the planner, and [Observer commit](https://github.com/hpoenixf/fundlix-eval/tree/5784d8239bef35aae05135d39d3674c36889354c) for this rehearsal. Use separate local checkouts if required. Never silently substitute another installed version.
3. Write `fundlix-release-rehearsal-fixtures@1`: an object with `schema` and `cases`, exactly one synthetic fixture for every selected projected case and none for unused pool entries. Each fixture has `caseId`, `caseVersion`, `rubricVersion`, `promptSha256`, `rubricSha256` copied from its frozen plan row, plus `positive` and `negative` strings. Use a prompt-compliant, complete positive without a trailing Chinese full stop, and a nonempty one-line answer with a wrong value or omitted field for the negative. These inputs are synthetic examples, not captured original answers.
4. End each of the four release-linked prompts with one exact, standalone directive: `Output contract: exactly one physical line, without Markdown or extra text.` or `输出契约：整个答案只能是一条物理行，不换行、不加 Markdown 或解释。` Review the rest of the prompt for conflicting prose; the command rejects explicit multi-line directions, but does not infer every possible natural-language constraint. The v2 limit applies to the **whole answer**, not separately to each rubric criterion. Multi-line context in the prompt is fine.

```sh
# Use absolute paths except for the trusted SHA-256. Use the archive from exact candidate CI, not a tag or a later rebuild.
(umask 077; set -C; node scripts/release-preflight-rehearse.mjs \
  "$FUNDLIX_CHECKOUT" "$PINNED_EVAL_SELECTION_CHECKOUT" "$PINNED_EVAL_OBSERVER_CHECKOUT" \
  "$REQUEST" "$CASEBOOK" "$PLAN" "$SYNTHETIC_FIXTURES" "$REMOTE_REF_READBACK" \
  "$PRIVATE_SCRATCH_PARENT" "$VERIFIED_ARCHIVE" "$ARCHIVE_SHA256" "$INSTALLED_CANDIDATE" > "$REHEARSAL_PROOF")
```

The operator verifies the publishing artifact through the existing Actions and installer checks before supplying the checksum. The rehearsal verifies it again and compares the embedded build receipt, package manifest, lock and research CLI entry point to the extracted files. It checks the receipt against the same frozen candidate commit, tree and package version, and compares the lock to the source commit. It does not execute the archive, authenticate the caller-supplied checksum, or attest every file on a modified server. For this comparison, use a fresh extraction rather than a running installation. The archive checksum covers the tarball; comparisons against the extraction sample only the four files listed above.

Successful rehearsal gives a deterministic `fundlix-release-rehearsal-proof@2` with source, plan, projected casebook, fixture, observed-ref, archive, receipt, lock and installed research CLI hashes; the two Eval pins; and counts, not answers. For all ten, the pinned evaluator and observer must agree in five scenarios: correct, wrong or missing, optional final Chinese `。`, an internal newline, and an extra conflicting value. This is evidence about synthetic scoring and those sampled files, not a release qualification, a full installation attestation, or publication approval.

To repeat the opt-in audit, append `--expect-proof "$REHEARSAL_PROOF"` to check the recorded proof against the current inputs. A mismatched plan, fixture, grader, version, ref, archive or sampled installed file makes this command fail closed without a valid proof. That failure does not authorize another paid attempt or add a new publishing or Stage requirement.

The repository's provider-free regression can use the same pins:

```sh
FUNDLIX_PREFLIGHT_TEST_EVAL="$PINNED_EVAL_SELECTION_CHECKOUT" \
FUNDLIX_PREFLIGHT_TEST_OBSERVER="$PINNED_EVAL_OBSERVER_CHECKOUT/integrations/observe.mjs" \
node --test test/release-preflight-plan.test.mjs
```

## Review scope and produce notes

Use the latest official stable tag, the packaging candidate and the applicable roadmap (for v1.4.2, review #427, #428 and #429). A later roadmap or compatibility item is not part of the candidate merely because it is linked. Check merged and reverted work against the final diff; record independently unverified paths, migration/upgrade notes and exclusions. Fundlix Data is deferred from v1.4.2, and SQLite cleanup is not a blocking dependency. This review and the independent optional fixed-casebook publish gate remain separate.

Once the candidate package's version actually matches the plan, use:

```sh
node scripts/release-scope-notes.mjs notes "$FUNDLIX_CHECKOUT" "$PLAN" "$SCOPED_EVIDENCE"
```

`SCOPED_EVIDENCE` schema `fundlix-release-notes-request@1` has `version`, `candidateSha`, `planSha256` (exact verified plan bytes), `roadmap` (Issue numbers), `pulls`, `issues`, `entries`, and `unverified` (plain statements). Prepare it from the **authorized GitHub read and real diff**, not PR-title similarity:

- Every pull has `number`, canonical `url`, `merged: true`, actual `mergeCommit` in the first-parent range, and explicit `links` of `{issue, relation: "closes"|"refs"}`. Use an empty links list only after checking; render that as **No linked Issue**. Every Issue mentioned, including roadmap entries, has one separate `{number, url}` record from the same repository. No unrelated or duplicate records.
- Every first-parent commit has one `{commit, pr, category, title, paths}` entry. Leave `pr: null` for a confirmed direct commit, never to hide a merged PR. Use one of Features, Fixes, Compatibility, Deprecations, Verification, or **Not shipped**. Exclude reverted/unfinished changes from the shipped groups. Shipped paths must be changed by the commit and still in the net diff; reviewers must still check retained behavior when multiple commits touch a path.
- This offline cross-check cannot attest who gathered GitHub metadata or whether prose faithfully represents the diff. Tags and GitHub data still need independent readback by the sole publisher. Keep the notes in the released checkout and link the actual tag, not moving `main`. If adding notes changes the candidate, review and re-pin the final revision; do not claim a pre-notes commit is the tagged source.

## Review self-hosted upgrades before publication

For new releases set `schema` to `fundlix-release-notes-request@2` in the same evidence file. Add an `upgrade` object with exactly five keys. Review each against the previous stable tag and pinned candidate.

- `postgres` covers migration order and prerequisites from the SQL inventory.
- `runtime` covers Node versions and image requirements.
- `config` covers changed defaults and opt-in settings.
- `worker` covers in-flight runs, drain requirements and worker compatibility.
- `rollback` explains when downgrade is safe or what must be restored first.

Each value has the form `{"status":"unverified","detail":"Existing runs have not been checked","paths":[]}`. Use `unchanged`, `optional` or `required` only after review and cite one or more shipped paths from the net diff. Missing evidence stays `unverified`. Write 8–320 characters on one line describing the finding and any steps. Check that the candidate's linked upgrade guides cover required and optional steps. Path membership cannot prove compatibility.

Run the notes command above and keep its entire upgrade section last in the final `notes` field. Before handing off the prepared publish request, check the actual file offline with the same plan, scope and any reviewed back-merge arguments.

```sh
node scripts/release-scope-notes.mjs verify-upgrade "$FUNDLIX_CHECKOUT" "$PLAN" "$SCOPED_EVIDENCE" "$REQUEST_CHECKOUT/.github/release.json"
```

Expect `UPGRADE_NOTES_MATCHED`. Resolve any mismatch before publishing. The check compares the version, candidate and unique rendered upgrade section. Review other prose separately for contradictions. Historical @1 notes remain readable. This command makes no network calls and leaves the publisher, request format and past releases unchanged.

## Report the three counts without importing previous usage

```sh
node scripts/release-scope-notes.mjs report "$PLAN" "$RESULT_ROWS"
```

`RESULT_ROWS` uses schema `fundlix-release-case-results@1` and the same `version`, `candidateSha`, `planSha256`, with one `rows` record for every frozen case, including not sent and unknown. A row is:

```json
{
  "caseId": "one-frozen-case",
  "runId": null,
  "dispatch": "not-sent",
  "original": null,
  "eval": { "verdict": "unscored", "answerSha256": null, "rubricSha256": null }
}
```

Other dispatch states are `sent` (confirmed) and `unknown` (not counted as sent). Use `original: {runId, answerSha256}` only for an independently read-back same-Run answer. A scored row's Eval verdict (`pass`/`fail`) binds to that answer hash and the frozen rubric hash. Report sent/original answers/Eval passes separately, alongside planned and unknown. No raw answer, token counts, receipt lookup, price, or previous-version budget belongs in the report. The new per-version ceiling is 200 Astra requests; the frozen batch still has ten cases and permits at most one request per case. Neither the plan nor this report authorizes spending, retries, or release.

### Versioned risk and pass-rate policy

For request v3, `releaseRisk` is low, normal (default), or high. The pinned public
planner is the source of truth for both private preselection and public validation:
`node scripts/release-preflight-plan.mjs resolve-policy <absolute-repo> <previous-tag> <candidate-sha> <risk> [release-version]`.
This offline command selects a floor, not evidence of a live run. Only a small,
explicitly low-risk documentation or version-metadata change may select 10;
shared authorization or deployment migrations require 30. Unknown scope does not
lower the floor. Use the optional version when the manifest has not been bumped.
The request can select a supported higher tier. The offline command
`node scripts/release-preflight-plan.mjs resolve-case-groups <10|20|30>`
reports the default split from the same pinned selection policy. At execution
and readback, consumers validate the frozen group quotas against the actual case
rows, deterministic strata, and selection digest; they do not infer the split
from the tier. Every v3 plan freezes
`questionCount`, `minPassRateBps` (9000–10000, default 9000),
`minQualified = ceil(questionCount × minPassRateBps / 10000)`, and
`caseGroups = {fixed,seeded,change}`. For example 9501 bps at 20 cases requires
20 successes. Receipts cannot lower or replace that tuple. Historical v2 is
unchanged. Offline policy tests and rehearsals do not authorize release.
