// Read-only adapter for one private Stage batch. No provider, observer launch,
// network, release, or status writes. Authority is the managed Stage snapshot,
// not a command exit code, an editable result row, or a usage/billing record.
// Run it inside the trusted Stage boundary; hashes verify consistency, not provenance.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { frozenTier, releasePlanEvidence } from "./release-preflight-plan.mjs";
import { releaseCounts } from "./release-scope-notes.mjs";

const { digest, require, shape } = releasePlanEvidence;
const isHash = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const runId = (v) =>
  typeof v === "string" && /^[a-z0-9][a-z0-9._:-]{0,127}$/.test(v);
const json = (bytes) =>
  JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
function optionalJson(bytes) {
  if (!bytes) return null;
  try {
    return json(bytes);
  } catch {
    return null;
  }
}
const owned = (attrs) =>
  !(attrs.mode & 0o077) &&
  (!process.getuid || attrs.uid === process.getuid() || attrs.uid === 0);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const scoreStates = new Set(["pass", "fail", "blocked"]);
const rubricMode = "single-line-optional-terminal-zh-period";
const evaluator = "published-rules@1";
const maxJson = 2 * 1024 * 1024;

function privateDirectory(path, { optional = false } = {}) {
  try {
    const st = lstatSync(path);
    require(st.isDirectory() &&
      owned(st) &&
      realpathSync(path) === path, "UNSAFE_PRIVATE_DIRECTORY");
    return true;
  } catch (error) {
    if (optional && error.code === "ENOENT") return false;
    throw error;
  }
}

function read(
  path,
  { privateFile = true, max = maxJson, optional = false } = {},
) {
  let fd;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const st = fstatSync(fd);
    require(st.isFile() &&
      st.size <= max &&
      (!privateFile || owned(st)), "UNSAFE_EVIDENCE_FILE");
    const bytes = Buffer.alloc(max + 1);
    let n = 0;
    while (n < bytes.length) {
      const size = readSync(fd, bytes, n, bytes.length - n, null);
      if (!size) break;
      n += size;
    }
    require(n <= max, "EVIDENCE_FILE_TOO_LARGE");
    return bytes.subarray(0, n);
  } catch (error) {
    if (optional && error.code === "ENOENT") return null;
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function snapshot(path, prefix, optional = false) {
  const bytes = read(path, { optional });
  const name = basename(path);
  // The managed runner uses content-addressed filenames. Refuse a mismatched
  // filename after an interrupted handoff; private local snapshots can be renamed.
  if (
    bytes &&
    name.startsWith(prefix + "-") &&
    /^[a-z-]+-[a-f0-9]{64}\.json$/.test(name)
  )
    require(name ===
      prefix + "-" + digest(bytes) + ".json", "STAGE_SNAPSHOT_HASH_MISMATCH");
  return bytes;
}

// Exactly the public Eval selector's ordered JSON byte representation. This
// verifies the already frozen rules, and does not implement or run a grader.
function rubricBytes(value) {
  const sort = (x) =>
    Array.isArray(x)
      ? x.map(sort)
      : x !== null && typeof x === "object"
        ? Object.fromEntries(
            Object.keys(x)
              .sort()
              .map((key) => [key, sort(x[key])]),
          )
        : x;
  return JSON.stringify(sort(value), null, 2) + "\n";
}

function reportedOriginal(report, expectedRunId) {
  const a = report?.answer,
    p = report?.publication,
    r = p?.receipt;
  return report?.kind === "published-answer" &&
    report.status === "completed" &&
    report.publicationStatus === "published" &&
    report.runId === expectedRunId &&
    !(
      typeof report.code === "string" &&
      /(?:^|_)UNKNOWN(?:_|$)/.test(report.code)
    ) &&
    typeof a?.text === "string" &&
    a.text.length <= 50_000 &&
    a.text.trim().length > 0 &&
    a.text.isWellFormed() &&
    !a.text.includes("\0") &&
    a.verification === "at-publication" &&
    Buffer.byteLength(a.text, "utf8") === a.bytes &&
    a.sha256 === digest(a.text) &&
    p?.content?.text === a.text &&
    r?.schemaVersion === "publication-receipt@1" &&
    r.runId === expectedRunId &&
    r.rootId === expectedRunId &&
    r.blockId === "answer" &&
    r.deliveryOrdinal === 1 &&
    [1, 2, 3].includes(r.revision) &&
    isHash(r.payloadHash) &&
    isHash(r.bindingHash)
    ? a.sha256
    : null;
}

const unscored = () => ({
  verdict: "unscored",
  answerSha256: null,
  rubricSha256: null,
});
const scoreBinding = (task, item, bookHash, reportBytes) => ({
  sourceType: "operator-capture",
  caseId: task.caseId,
  runId: task.runId,
  caseVersion: item.version,
  rubricVersion: item.rubric.version,
  questionSha256: task.promptSha256,
  casebookSha256: bookHash,
  reportSha256: digest(reportBytes),
  evaluator,
});

function grade({
  directory,
  tiered,
  observation,
  task,
  item,
  bookHash,
  reportBytes,
  answerSha256,
  rubricSha256,
}) {
  if (!observation || !scoreStates.has(observation.state)) return unscored();
  const binding = scoreBinding(task, item, bookHash, reportBytes);
  const key = digest(JSON.stringify(binding));
  if (observation.key !== key) return unscored();
  const bytes = read(join(directory, key + ".json"), { optional: true });
  if (!bytes) return unscored();
  const score = optionalJson(bytes);
  const maximum = item.rubric.criteria.reduce(
    (sum, criterion) => sum + criterion.points,
    0,
  );
  if (
    !shape(score, [
      "schema",
      "key",
      "binding",
      "answerSha256",
      "verdict",
      "points",
      "maximum",
    ]) ||
    score.schema !== "fundlix-observed-score@1" ||
    score.key !== key ||
    !same(score.binding, binding) ||
    score.answerSha256 !== answerSha256 ||
    score.verdict !== observation.state ||
    !Number.isSafeInteger(score.points) ||
    score.points < 0 ||
    score.points > maximum ||
    score.maximum !== maximum ||
    score.points !== observation.points ||
    (score.verdict === "pass" && score.points < item.rubric.passPoints) ||
    (score.verdict === "fail" && score.points >= item.rubric.passPoints)
  )
    return unscored();
  // release-scope-notes@1 has no blocked label; the veto still cannot count as
  // a pass. The observer's private evidence retains the specific verdict.
  return {
    verdict: tiered ? score.verdict : score.verdict === "pass" ? "pass" : "fail",
    answerSha256,
    rubricSha256,
  };
}

export function stageCaseResults({
  planFile,
  batchDirectory,
  observerStatusFile,
  inventoryFile,
}) {
  const planBytes = read(resolve(planFile), { privateFile: false });
  const plan = json(planBytes);
  const { planned } = frozenTier(plan);
  const result = {
    schema: "fundlix-release-case-results@1",
    version: plan.version,
    candidateSha: plan.candidateSha,
    planSha256: digest(planBytes),
    rows: plan.cases.map(({ caseId }) => ({
      caseId,
      runId: null,
      dispatch: "not-sent",
      original: null,
      eval: unscored(),
    })),
  };
  // Reuse the release consumer's plan validation before touching private files.
  releaseCounts({ planBytes, report: result });

  const batch = resolve(batchDirectory),
    inventoryPath = resolve(inventoryFile),
    observerPath = resolve(observerStatusFile),
    scoreDirectory = join(batch, "live-scores");
  privateDirectory(batch);
  privateDirectory(join(batch, "reports"));
  privateDirectory(join(batch, "questions"));
  privateDirectory(dirname(inventoryPath));
  privateDirectory(dirname(observerPath));
  const hasScoreDirectory = privateDirectory(scoreDirectory, {
    optional: true,
  });

  const bookBytes = read(join(batch, "release-casebook.json")),
    book = json(bookBytes),
    bookHash = digest(bookBytes);
  const { tasks, casebookSha256 } = json(read(join(batch, "tasks.json")));
  const manifest = json(read(join(batch, "manifest.json")));
  require(shape(book, ["schema", "cases"]) &&
    book.schema === "fundlix-eval-cases@1" &&
    Array.isArray(book.cases) &&
    book.cases.length === planned &&
    casebookSha256 === bookHash &&
    Array.isArray(tasks) &&
    tasks.length === planned &&
    shape(manifest, ["schema", "sourceType", "cases"]) &&
    manifest.schema === "fundlix-cli-report-manifest@1" &&
    manifest.sourceType === "operator-capture" &&
    Array.isArray(manifest.cases) &&
    manifest.cases.length === planned, "INVALID_OPERATOR_CAPTURE_BINDINGS");

  const inventory = json(snapshot(inventoryPath, "inventory"));
  require(shape(inventory, ["schema", "candidateSha", "planSha256", "rows"]) &&
    inventory.schema === "fundlix-stage-dispatch-inventory@1" &&
    inventory.candidateSha === result.candidateSha &&
    inventory.planSha256 === result.planSha256 &&
    Array.isArray(inventory.rows) &&
    inventory.rows.length === planned, "DISPATCH_INVENTORY_MISMATCH");
  const dispatchByCase = new Map();
  for (const item of inventory.rows) {
    require(shape(item, ["caseId", "runId", "dispatch"]) &&
      runId(item.runId) &&
      ["not-sent", "sent", "unknown"].includes(item.dispatch) &&
      !dispatchByCase.has(item.caseId), "DISPATCH_INVENTORY_MISMATCH");
    dispatchByCase.set(item.caseId, item);
  }

  const statusBytes = snapshot(observerPath, "observer", true);
  const status = statusBytes && json(statusBytes);
  if (statusBytes)
    require(shape(status, ["schema", "rows"]) &&
      status.schema === "fundlix-observed-status@1" &&
      Array.isArray(status.rows) &&
      status.rows.length === planned, "OBSERVER_STATUS_MISMATCH");

  const seenRuns = new Set();
  for (const [i, planned] of plan.cases.entries()) {
    const { caseId, caseVersion, promptSha256, rubricSha256, rubricVersion } =
      planned;
    const task = tasks[i],
      bound = manifest.cases[i],
      item = book.cases[i],
      entry = dispatchByCase.get(caseId),
      observation = status?.rows[i];
    require(shape(task, [
      "caseId",
      "runId",
      "promptSha256",
      "questionFile",
      "reportFile",
      "action",
    ]) &&
      task.caseId === caseId &&
      runId(task.runId) &&
      !seenRuns.has(task.runId) &&
      task.promptSha256 === promptSha256 &&
      task.action === "submit" &&
      task.questionFile === "questions/" + caseId + ".txt" &&
      task.reportFile === "reports/" + caseId + ".report.json" &&
      shape(bound, [
        "caseId",
        "runId",
        "promptSha256",
        "report",
        "caseVersion",
        "rubricVersion",
      ]) &&
      bound.caseId === caseId &&
      bound.runId === task.runId &&
      bound.report === null &&
      bound.caseVersion === caseVersion &&
      bound.promptSha256 === promptSha256 &&
      bound.rubricVersion === rubricVersion &&
      item?.id === caseId &&
      item.version === caseVersion &&
      typeof item.prompt === "string" &&
      digest(item.prompt) === promptSha256 &&
      item.rubric?.version === rubricVersion &&
      item.rubric.lineMatch === rubricMode &&
      digest(rubricBytes(item.rubric)) === rubricSha256 &&
      read(join(batch, task.questionFile), { max: 64_000 }).equals(
        Buffer.from(item.prompt, "utf8"),
      ), "FROZEN_CASE_BINDING_MISMATCH");
    seenRuns.add(task.runId);
    require(entry?.runId === task.runId, "DISPATCH_INVENTORY_MISMATCH");
    if (statusBytes)
      require(observation?.caseId === caseId &&
        observation.runId === task.runId &&
        ["pending", "unscored", "pass", "fail", "blocked"].includes(
          observation.state,
        ), "OBSERVER_STATUS_MISMATCH");

    const row = {
      caseId,
      runId: task.runId,
      dispatch: entry.dispatch,
      original: null,
      eval: unscored(),
    };
    if (entry.dispatch === "sent") {
      const reportBytes = read(join(batch, task.reportFile), {
        optional: true,
      });
      if (reportBytes) {
        const answerSha256 = reportedOriginal(
          optionalJson(reportBytes),
          task.runId,
        );
        if (answerSha256) {
          row.original = { runId: task.runId, answerSha256 };
          if (hasScoreDirectory)
            row.eval = grade({
              directory: scoreDirectory,
              tiered: plan.questionCount !== undefined,
              observation,
              task,
              item,
              bookHash,
              reportBytes,
              answerSha256,
              rubricSha256,
            });
        }
      }
    }
    result.rows[i] = row;
  }
  releaseCounts({ planBytes, report: result });
  return result;
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const args = process.argv.slice(2);
  if (args.length !== 4) {
    process.stderr.write(
      "Usage: node scripts/release-stage-case-results.mjs PLAN BATCH OBSERVER_STATUS STAGE_DISPATCH_INVENTORY\n",
    );
    process.exitCode = 2;
  } else {
    try {
      const [planFile, batchDirectory, observerStatusFile, inventoryFile] =
        args;
      const result = stageCaseResults({
        planFile,
        batchDirectory,
        observerStatusFile,
        inventoryFile,
      });
      process.stdout.write(JSON.stringify(result) + "\n");
    } catch (error) {
      // Never surface private paths, JSON parser output, or evidence bytes.
      const code = /^[A-Z][A-Z0-9_]{2,70}$/.test(error?.message)
        ? error.message
        : "INVALID_OR_UNAVAILABLE_EVIDENCE";
      process.stderr.write("Stage case results: " + code + "\n");
      process.exitCode = 1;
    }
  }
}
