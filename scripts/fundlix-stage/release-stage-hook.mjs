#!/usr/bin/env node
import { validTierRule } from '../release-preflight-plan.mjs';
// Read-only stdin/stdout bridge for release-flow's managed Stage hook. It does
// not run Stage, authenticate a caller, or grant publication eligibility.
import {
  constants,
  lstatSync,
  openSync,
  fstatSync,
  readSync,
  closeSync,
  realpathSync
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { releaseCounts } from '../release-scope-notes.mjs';

const stable = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const sha = /^[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;
const token = /^[A-Z][A-Z0-9_]{1,80}$/;
const terminalPhases = new Set(['blocked', 'waiting', 'complete']);
const reserved = new Set([
  'BATCH_OBSERVED',
  'EXISTING_RUNS_READ_ONLY',
  'CANDIDATE_READY',
  'PUBLISHED_VERIFIED'
]);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const decode = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const json = (bytes) => JSON.parse(decode(bytes));
const tiered = (ref) => Object.hasOwn(ref, 'questionCount');
const matches = (value, re) => typeof value === 'string' && re.test(value);
const fixed = (value, fields) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).length === fields.length &&
  fields.every((key) => Object.hasOwn(value, key));
function check(ok, code) {
  if (!ok) throw Error(code);
}
const privateOwner = (s) => (s.mode & 0o077) === 0 && [0, process.geteuid?.()].includes(s.uid);

function privateDir(path, optional = false) {
  check(isAbsolute(path) && resolve(path) === path, 'INVALID_SNAPSHOT_PATH');
  try {
    const stat = lstatSync(path);
    check(
      stat.isDirectory() && privateOwner(stat) && realpathSync(path) === path,
      'INVALID_SNAPSHOT_PATH'
    );
    return path;
  } catch (err) {
    if (optional && err.code === 'ENOENT') return null;
    throw err;
  }
}

function privateBytes(path, max, optional = false) {
  privateDir(dirname(path));
  let fd;
  try {
    fd = openSync(path, constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_RDONLY);
    const stat = fstatSync(fd);
    check(stat.isFile() && privateOwner(stat) && stat.size <= max, 'INVALID_SNAPSHOT_FILE');
    const b = Buffer.alloc(max + 1);
    let n = 0;
    while (n < b.length) {
      const bytes = readSync(fd, b, n, b.length - n, null);
      if (!bytes) break;
      n += bytes;
    }
    check(n <= max, 'INVALID_SNAPSHOT_FILE');
    return b.subarray(0, n);
  } catch (err) {
    if (optional && err.code === 'ENOENT') return null;
    throw err;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function assertBinding(ref) {
  check(
    ref && fixed(ref, ['version', 'candidate', 'planSha256', ...(tiered(ref) ? ['questionCount','minPassRateBps','minQualified'] : [])]) &&
      (!tiered(ref) || validTierRule(ref)) &&
      matches(ref.version, stable) &&
      matches(ref.candidate, sha) &&
      matches(ref.planSha256, sha256),
    'INVALID_STAGE_HOOK_INPUT'
  );
}

export function snapshotKey(ref) {
  assertBinding(ref);
  return hash(JSON.stringify([ref.version, ref.candidate, ref.planSha256]));
}

function redactedResults(ref, planBytes, resultsBytes) {
  const result = json(resultsBytes);
  check(
    hash(planBytes) === ref.planSha256 &&
      result.version === ref.version &&
      result.candidateSha === ref.candidate &&
      result.planSha256 === ref.planSha256,
    'STAGE_SNAPSHOT_BINDING_MISMATCH'
  );
  const c = releaseCounts({ planBytes, report: result });
  return {
    counts: {
      sent: c.unknownSend ? null : c.sent,
      confirmedSent: c.sent,
      originals: c.originalAnswers,
      qualified: c.evalPasses,
      unknown: c.unknownSend
    },
    ...(tiered(ref) ? { redline: c.redline, unscored: c.unscored } : {}),
    resultSha256: hash(resultsBytes)
  };
}

function readTerminal(bytes, total) {
  const content = decode(bytes);
  // No replay from a partially written terminal line; the producer seals bytes
  // before making them visible, and this reader never starts a recovery attempt.
  check(content.endsWith('\n'), 'STAGE_TRANSCRIPT_INCOMPLETE');
  const rows = content
    .slice(0, -1)
    .split('\n')
    .map((line) => JSON.parse(line));
  check(rows.length <= 512, 'INVALID_STAGE_TRANSCRIPT');
  const end = rows.at(-1);
  check(terminalPhases.has(end?.phase), 'STAGE_TRANSCRIPT_INCOMPLETE');
  check(
    rows.slice(0, -1).every((r) => r && !terminalPhases.has(r.phase)) &&
      matches(end.code, token) &&
      matches(end.next, token) &&
      end.denominator === total &&
      (end.phase === 'complete' ? end.code === 'BATCH_OBSERVED' : !reserved.has(end.code)),
    'INVALID_STAGE_TRANSCRIPT'
  );
  return end;
}

function termCounts(c, total) {
  if (c === null) return null;
  check(
    c &&
      [c.confirmedSent, c.originals, c.qualified, c.unknown].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= total) &&
      c.qualified <= c.originals &&
      c.originals <= c.confirmedSent &&
      c.confirmedSent + c.unknown <= total &&
      (c.unknown ? c.sent === null : c.sent === c.confirmedSent),
    'INVALID_STAGE_TRANSCRIPT_COUNTS'
  );
  return {
    sent: c.sent,
    confirmedSent: c.confirmedSent,
    originals: c.originals,
    qualified: c.qualified,
    unknown: c.unknown
  };
}

export function readStageSnapshot(
  ref,
  { stageTranscript = null, planBytes = null, resultsBytes = null }
) {
  assertBinding(ref);
  const total = tiered(ref) ? ref.questionCount : 10;
  if (planBytes) {
    const plan = json(planBytes);
    check(hash(planBytes) === ref.planSha256 && plan.version === ref.version && plan.candidateSha === ref.candidate &&
      plan.schema === (tiered(ref) ? 'fundlix-release-preflight-plan@3' : 'fundlix-release-preflight-plan@2') &&
      Object.hasOwn(plan, 'questionCount') === tiered(ref) && (!tiered(ref) || ['questionCount','minPassRateBps','minQualified'].every(k=>plan[k]===ref[k])) &&
      plan.cases?.length === total, 'STAGE_SNAPSHOT_BINDING_MISMATCH');
  }
  const report = resultsBytes && planBytes ? redactedResults(ref, planBytes, resultsBytes) : null;
  const base = { ...ref, releaseEligible: false };
  // A historical/exported sanitized report is useful readback, never an
  // authenticated Stage terminal or approval for this release invocation.
  if (!stageTranscript)
    return report
      ? {
          ...base,
          code: 'STAGE_REDACTED_RESULTS_ONLY',
          next: 'CHECK_MANAGED_STAGE_TERMINAL',
          ...report
        }
      : { ...base, code: 'STAGE_SNAPSHOT_PENDING', next: 'READ_SAME_RUNS_ONLY', counts: null };
  const end = readTerminal(stageTranscript, total),
    c = termCounts(end.counts, total);
  if (tiered(ref) && end.phase === 'complete') check(['questionCount','minPassRateBps','minQualified'].every(k=>end[k]===ref[k]), 'STAGE_TERMINAL_BINDING_INVALID');
  if (report && c)
    check(JSON.stringify(report.counts) === JSON.stringify(c), 'STAGE_SNAPSHOT_NOT_SYNCHRONIZED');
  if (end.phase !== 'complete') return { ...base, code: end.code, next: end.next, counts: c };
  check(
    c?.sent === total &&
      c.originals === total &&
      c.unknown === 0 &&
      matches(end.inventoryKey, sha256) &&
      matches(end.observerKey, sha256) &&
      matches(end.observerRevision, sha),
    'STAGE_TERMINAL_BINDING_INVALID'
  );
  if (!report)
    return {
      ...base,
      code: 'STAGE_RESULT_EXPORT_PENDING',
      next: 'EXPORT_SAME_RUN_RESULTS',
      counts: c
    };
  return {
    ...base,
    ...report,
    ...(tiered(ref) ? { runtimeHealthy: end.runtimeHealthy === true } : {}),
    code: 'BATCH_OBSERVED',
    next: 'VERIFY_EXISTING_RELEASE_QUALIFICATION',
    observerRevision: end.observerRevision,
    inventoryKey: end.inventoryKey,
    observerKey: end.observerKey
  };
}

const fallback = (code) => ({
  code,
  next: 'READ_SAME_RUNS_ONLY',
  counts: null,
  releaseEligible: false
});
export function observePersistedStage(ref, configFile) {
  assertBinding(ref);
  const spec = json(privateBytes(configFile, 8192));
  check(
    fixed(spec, ['schema', 'snapshotRoot']) && spec.schema === 'fundlix-release-stage-hook@1',
    'INVALID_STAGE_HOOK_CONFIG'
  );
  const root = privateDir(spec.snapshotRoot);
  const key = snapshotKey(ref);
  const snapshot = privateDir(join(root, key), true);
  if (!snapshot) return fallback('STAGE_SNAPSHOT_PENDING');
  return readStageSnapshot(ref, {
    stageTranscript: privateBytes(join(snapshot, 'stage-run.jsonl'), 256 * 1024, true),
    planBytes: privateBytes(join(snapshot, 'plan.json'), 256 * 1024, true),
    resultsBytes: privateBytes(join(snapshot, 'case-results.json'), 256 * 1024, true)
  });
}

async function stdinBytes() {
  const chunks = [];
  let count = 0;
  for await (const chunk of process.stdin) {
    count += chunk.length;
    check(count <= 8192, 'INVALID_STAGE_HOOK_INPUT');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  let result;
  try {
    // release-flow sends no args and resets the environment. The installed
    // managed host supplies its protected sidecar beside the hook. A local
    // offline witness may supply an explicit protected config for readback.
    check(process.argv.length <= 3, 'INVALID_STAGE_HOOK_INPUT');
    const cfg =
      process.argv[2] ??
      fileURLToPath(new URL('./release-stage-hook.config.json', import.meta.url));
    result = observePersistedStage(json(await stdinBytes()), cfg);
  } catch (error) {
    result = fallback(
      matches(error?.message, token) ? error.message : 'MANAGED_STAGE_READBACK_UNAVAILABLE'
    );
  }
  // The orchestrator expects one JSON object, even when Stage is waiting or
  // blocked. A shell exit status here is no statement of Stage success.
  process.stdout.write(JSON.stringify(result) + '\n');
}
