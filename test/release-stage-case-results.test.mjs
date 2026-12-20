import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { releaseCounts } from "../scripts/release-scope-notes.mjs";
import { stageCaseResults } from "../scripts/release-stage-case-results.mjs";

const digest = (x) => createHash("sha256").update(x).digest("hex");
const rubric = {
  // In canonical public Eval key order.
  criteria: [
    {
      acceptedLines: ["offline fixture line"],
      id: "one",
      label: "fixture",
      points: 1,
    },
  ],
  lineMatch: "single-line-optional-terminal-zh-period",
  passPoints: 1,
  redLines: [],
  version: "2",
};
const script = fileURLToPath(
  new URL("../scripts/release-stage-case-results.mjs", import.meta.url),
);
const write = (path, data) => writeFileSync(path, data, { mode: 0o600 });
const put = (path, object) => write(path, JSON.stringify(object) + "\n");
const get = (path) => JSON.parse(readFileSync(path, "utf8"));

// Synthetic protocol responses from an emulated Stage, with a fake release,
// fake IDs and constant non-answer fixtures. Nothing contacts a live Stage.
function make(t, sourceType = "operator-capture") {
  const work = resolve("test-output");
  mkdirSync(work, { recursive: true, mode: 0o700 });
  const root = mkdtempSync(join(work, "release-stage-results-fixture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const batchDirectory = join(root, "batch");
  for (const folder of [
    batchDirectory,
    ...["questions", "reports", "live-scores"].map((s) =>
      join(batchDirectory, s),
    ),
  ])
    mkdirSync(folder, { mode: 0o700 });

  const items = Array.from({ length: 10 }, (_, i) => ({
    id: "fake-case-" + i,
    version: "1",
    prompt: "Synthetic input " + i,
    rubric,
  }));
  const plan = {
    schema: "fundlix-release-preflight-plan@2",
    version: "0.0.9",
    previousTag: "v0.0.8",
    previousSha: "a".repeat(40),
    candidateSha: "b".repeat(40),
    candidateTree: "c".repeat(40),
    profile: {
      model: "gpt-6.3-astra",
      maxRequestsPerCase: 1,
      maxRequestsPerVersion: 100,
    },
    cases: items.map(({ id, version, prompt }, i) => ({
      caseId: id,
      caseVersion: version,
      promptSha256: digest(prompt),
      rubricVersion: rubric.version,
      rubricSha256: digest(JSON.stringify(rubric, null, 2) + "\n"),
      group: i < 3 ? "fixed" : i < 6 ? "seeded" : "change",
    })),
  };
  const planFile = join(root, "plan.json"),
    observerStatusFile = join(root, "observer.json"),
    inventoryFile = join(root, "inventory.json"),
    book = join(batchDirectory, "release-casebook.json");
  put(planFile, plan);
  put(book, { schema: "fundlix-eval-cases@1", cases: items });
  const bookHash = digest(readFileSync(book));
  const tasks = plan.cases.map(({ caseId, promptSha256 }, i) => ({
    action: "submit",
    caseId,
    runId: "fake-run-" + i,
    promptSha256,
    questionFile: "questions/" + caseId + ".txt",
    reportFile: "reports/" + caseId + ".report.json",
  }));
  put(join(batchDirectory, "tasks.json"), { casebookSha256: bookHash, tasks });
  put(join(batchDirectory, "manifest.json"), {
    schema: "fundlix-cli-report-manifest@1",
    sourceType,
    cases: tasks.map(({ caseId, runId, promptSha256 }) => ({
      caseId,
      runId,
      promptSha256,
      report: null,
      caseVersion: "1",
      rubricVersion: "2",
    })),
  });
  for (const [i, task] of tasks.entries())
    write(join(batchDirectory, task.questionFile), items[i].prompt);

  const inventory = {
    schema: "fundlix-stage-dispatch-inventory@1",
    candidateSha: plan.candidateSha,
    planSha256: digest(readFileSync(planFile)),
    rows: tasks.map(({ caseId, runId }, i) => ({
      caseId,
      runId,
      dispatch: i < 4 ? "sent" : i === 4 ? "unknown" : "not-sent",
    })),
  };
  const observations = {
    schema: "fundlix-observed-status@1",
    rows: tasks.map(({ caseId, runId }) => ({
      caseId,
      runId,
      state: "pending",
    })),
  };
  put(inventoryFile, inventory);
  put(observerStatusFile, observations);

  function add(i, verdict, mutate = () => {}) {
    const { caseId, runId, promptSha256, reportFile } = tasks[i];
    const text = "offline fixture line。";
    const report = {
      kind: "published-answer",
      status: "completed",
      publicationStatus: "published",
      runId,
      answer: {
        text,
        sha256: digest(text),
        bytes: Buffer.byteLength(text),
        verification: "at-publication",
      },
      publication: {
        content: { text },
        receipt: {
          schemaVersion: "publication-receipt@1",
          runId,
          rootId: runId,
          blockId: "answer",
          deliveryOrdinal: 1,
          revision: 1,
          payloadHash: digest("test body"),
          bindingHash: digest("test binding"),
        },
      },
    };
    mutate(report);
    const reportPath = join(batchDirectory, reportFile);
    put(reportPath, report);
    if (!verdict) return { reportPath };
    const binding = {
      sourceType,
      caseId,
      runId,
      caseVersion: "1",
      rubricVersion: "2",
      questionSha256: promptSha256,
      casebookSha256: bookHash,
      reportSha256: digest(readFileSync(reportPath)),
      evaluator: "published-rules@1",
    };
    const key = digest(JSON.stringify(binding));
    const points = verdict === "fail" ? 0 : 1;
    const scorePath = join(batchDirectory, "live-scores", key + ".json");
    put(scorePath, {
      schema: "fundlix-observed-score@1",
      key,
      binding,
      answerSha256: report.answer.sha256,
      verdict,
      points,
      maximum: 1,
    });
    observations.rows[i] = { caseId, runId, state: verdict, points, key };
    put(observerStatusFile, observations);
    return { reportPath, scorePath };
  }
  const args = { planFile, batchDirectory, observerStatusFile, inventoryFile };
  return { args, planFile, inventoryFile, observerStatusFile, inventory, add };
}

test("joins frozen dispatch, native originals and private observer into the existing release consumer", (t) => {
  const ctx = make(t);
  ctx.add(0, "pass");
  ctx.add(1, "blocked");
  ctx.add(2, null);
  ctx.add(3, "pass", (r) => {
    r.answer.bytes += 1;
  });
  ctx.add(4, "pass"); // Transport uncertain: never infer dispatch from a report/score.
  ctx.add(5, "pass"); // Explicitly not sent: observer evidence alone can never count.
  const out = stageCaseResults(ctx.args);
  const counts = releaseCounts({
    planBytes: readFileSync(ctx.planFile),
    report: out,
  });
  assert.deepEqual(
    [
      counts.planned,
      counts.sent,
      counts.originalAnswers,
      counts.evalPasses,
      counts.unknownSend,
    ],
    [10, 4, 3, 1, 1],
  );
  assert.deepEqual(
    out.rows.map((r) => r.eval.verdict),
    [
      "pass",
      "fail",
      "unscored",
      "unscored",
      "unscored",
      "unscored",
      "unscored",
      "unscored",
      "unscored",
      "unscored",
    ],
  );
  assert.equal(
    out.rows[2].original.answerSha256,
    digest("offline fixture line。"),
  );
  assert.equal(out.rows[3].original, null);
  assert.equal(out.rows[4].original, null);
  assert.doesNotMatch(
    JSON.stringify(out),
    /offline fixture line|Synthetic input|token|receipt|binding/,
  );
});

test("missing status or stale observer evidence cannot qualify an otherwise confirmed original", (t) => {
  const ctx = make(t);
  const { reportPath, scorePath } = ctx.add(0, "pass");
  const score = get(scorePath);
  score.answerSha256 = digest("different text");
  put(scorePath, score);
  assert.equal(stageCaseResults(ctx.args).rows[0].eval.verdict, "unscored");
  assert.ok(stageCaseResults(ctx.args).rows[0].original);
  ctx.add(0, "pass");
  write(reportPath, readFileSync(reportPath, "utf8") + " ");
  assert.equal(stageCaseResults(ctx.args).rows[0].eval.verdict, "unscored");
  assert.ok(stageCaseResults(ctx.args).rows[0].original);
  const missing = join(
    dirname(ctx.observerStatusFile),
    "status-not-written-yet.json",
  );
  assert.equal(
    stageCaseResults({ ...ctx.args, observerStatusFile: missing }).rows[0].eval
      .verdict,
    "unscored",
  );
  write(reportPath, '{"incomplete":');
  assert.equal(stageCaseResults(ctx.args).rows[0].original, null);
});

test("rejects synthetic label, candidate drift, run drift and casebook/rubric replacement", (t) => {
  assert.throws(
    () => stageCaseResults(make(t, "synthetic-fixture").args),
    /INVALID_OPERATOR_CAPTURE_BINDINGS/,
  );
  const ctx = make(t);
  const originalInventory = structuredClone(ctx.inventory);
  ctx.inventory.planSha256 = digest("different plan");
  put(ctx.inventoryFile, ctx.inventory);
  assert.throws(
    () => stageCaseResults(ctx.args),
    /DISPATCH_INVENTORY_MISMATCH/,
  );
  ctx.inventory.planSha256 = originalInventory.planSha256;
  ctx.inventory.rows[1].runId = "stale-run";
  put(ctx.inventoryFile, ctx.inventory);
  assert.throws(
    () => stageCaseResults(ctx.args),
    /DISPATCH_INVENTORY_MISMATCH/,
  );
  put(ctx.inventoryFile, originalInventory);
  const bookPath = join(ctx.args.batchDirectory, "release-casebook.json");
  const tasksPath = join(ctx.args.batchDirectory, "tasks.json");
  const edited = get(bookPath);
  edited.cases[0].rubric.criteria[0].acceptedLines = ["different rule"];
  put(bookPath, edited);
  put(tasksPath, {
    ...get(tasksPath),
    casebookSha256: digest(readFileSync(bookPath)),
  });
  assert.throws(
    () => stageCaseResults(ctx.args),
    /FROZEN_CASE_BINDING_MISMATCH/,
  );
});

test("CLI emits no raw contents or paths on unsafe/malformed private evidence", (t) => {
  const ctx = make(t);
  const args = Object.values(ctx.args);
  const read = () =>
    spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  const ok = read();
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).rows.length, 10);
  chmodSync(ctx.inventoryFile, 0o644);
  const unsafe = read();
  assert.equal(unsafe.status, 1);
  assert.equal(unsafe.stdout, "");
  assert.equal(unsafe.stderr, "Stage case results: UNSAFE_EVIDENCE_FILE\n");
  chmodSync(ctx.inventoryFile, 0o600);
  write(ctx.inventoryFile, '{"secret sample value":');
  const invalid = read();
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(
    invalid.stderr,
    "Stage case results: INVALID_OR_UNAVAILABLE_EVIDENCE\n",
  );
});

test("crosschecks managed content-addressed Stage snapshots by actual file bytes", (t) => {
  const ctx = make(t);
  const body = readFileSync(ctx.inventoryFile);
  const correct = join(
    dirname(ctx.inventoryFile),
    "inventory-" + digest(body) + ".json",
  );
  write(correct, body);
  assert.equal(
    stageCaseResults({ ...ctx.args, inventoryFile: correct }).rows[0].dispatch,
    "sent",
  );
  const wrong = join(
    dirname(ctx.inventoryFile),
    "inventory-" + "0".repeat(64) + ".json",
  );
  write(wrong, body);
  assert.throws(
    () => stageCaseResults({ ...ctx.args, inventoryFile: wrong }),
    /STAGE_SNAPSHOT_HASH_MISMATCH/,
  );
});
