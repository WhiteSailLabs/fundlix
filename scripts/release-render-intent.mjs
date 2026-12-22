#!/usr/bin/env node
// Renders reviewed release notes only. This does not write a branch, trigger CI, or prove who produced the supplied Stage report.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { frozenTier } from "./release-preflight-plan.mjs";
import { releaseCounts } from "./release-scope-notes.mjs";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const check = (ok, code) => {
  if (!ok) throw new Error(code);
};
const read = (p) => {
  const buf = readFileSync(p);
  check(buf.length <= 262144, "INPUT_TOO_LARGE");
  return buf;
};
function json(p) {
  return JSON.parse(read(p));
}
function main([
  templatePath,
  bundlePath,
  planPath,
  taskPath,
  resultPath,
  observerRev,
]) {
  check(
    observerRev && /^[0-9a-f]{40}$/.test(observerRev),
    "NEED_EXACT_PUBLIC_OBSERVER_REVISION",
  );
  const tmpl = json(templatePath),
    bundle = json(bundlePath),
    task = json(taskPath);
  const plan = read(planPath),
    result = json(resultPath);
  check(
    bundle.candidate?.repo === "hpoenixf/fundlix" &&
      bundle.candidate.branch === "release/" + tmpl.version &&
      bundle.candidate.version === tmpl.version &&
      /^[0-9a-f]{40}$/.test(bundle.candidate.sha) &&
      bundle.candidate.sha === tmpl.candidateSha &&
      tmpl.deploymentAsset?.artifactId === bundle.artifact?.id &&
      tmpl.deploymentAsset?.sha256 === bundle.artifact?.tarSha256 &&
      bundle.artifact?.headSha === bundle.candidate.sha &&
      sha256(plan) === bundle.files?.plan?.sha256 &&
      sha256(read(taskPath)) === bundle.files?.tasks?.sha256,
    "CANDIDATE_OR_BATCH_MISMATCH",
  );
  const { planned, minQualified } = frozenTier(JSON.parse(plan));
  const frozen = new Map(task.tasks.map((x) => [x.caseId, x.runId]));
  check(
    task.tasks.length === planned && frozen.size === planned &&
      result.rows?.length === frozen.size &&
      result.rows.every(
        (row) => frozen.has(row.caseId) && row.runId === frozen.get(row.caseId),
      ),
    "RESULT_RUN_IDS_DO_NOT_MATCH_FREEZE",
  );
  const c = releaseCounts({ planBytes: plan, report: result });
  check(
    c.candidateSha === tmpl.candidateSha &&
      c.version === tmpl.version &&
      (c.redline === undefined || (c.redline === 0 && c.unscored === 0 &&
        c.evalPasses >= minQualified)) &&
      c.unknownSend === 0 &&
      c.sent === c.planned &&
      c.originalAnswers === c.planned,
    "BATCH_INCOMPLETE_OR_UNKNOWN",
  );
  const values = {
    SENT: c.sent,
    ORIGINALS: c.originalAnswers,
    QUALIFIED: c.evalPasses,
    EVAL_REV: observerRev,
  };
  tmpl.notes = tmpl.notes.replace(
    /__(SENT|ORIGINALS|QUALIFIED|EVAL_REV)__/g,
    (_, k) => String(values[k]),
  );
  check(!/__\w+__/.test(tmpl.notes), "UNRESOLVED_TEMPLATE");
  // Deliberately false: only the unique publisher, after independent source and acceptance readback,
  // may turn this metadata into the normal reviewed release intent.
  tmpl.publish = false;
  process.stdout.write(JSON.stringify(tmpl, null, 2) + "\n");
}
try {
  main(process.argv.slice(2));
} catch (e) {
  const code =
    typeof e?.message === "string" && /^[A-Z_]+$/.test(e.message)
      ? e.message
      : "INVALID_OR_UNAVAILABLE_INPUT";
  process.stderr.write(
    JSON.stringify({ phase: "publication-notes", status: "blocked", code }) +
      "\n",
  );
  process.exitCode = 2;
}
