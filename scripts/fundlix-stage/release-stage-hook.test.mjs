import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { fixtureSelection } from '../../test/fixtures/frozen-tier-selection.mjs';
import { runRelease } from './release-flow.mjs';
import { observePersistedStage, readStageSnapshot, snapshotKey } from './release-stage-hook.mjs';

const sha = (v) => createHash('sha256').update(v).digest('hex');
const bytes = (x) => Buffer.from(JSON.stringify(x) + '\n');
const riskFree = 'SYNTHETIC_STATUS_MARKER_NOT_FOR_OUTPUT';
function batch(version, candidate, { unknown = false } = {}) {
  const planBytes = bytes({
    schema: 'fundlix-release-preflight-plan@2',
    version,
    previousTag: 'v0.0.1',
    previousSha: 'a'.repeat(40),
    candidateSha: candidate,
    candidateTree: 'b'.repeat(40),
    profile: { model: 'gpt-6.3-astra', maxRequestsPerCase: 1, maxRequestsPerVersion: 100 },
    cases: Array.from({ length: 10 }, (_, i) => ({
      caseId: 'fixture-' + i,
      group: i < 3 ? 'fixed' : i < 6 ? 'seeded' : 'change',
      rubricVersion: '2',
      promptSha256: sha('synthetic question ' + i),
      rubricSha256: sha('fake rubric ' + i)
    }))
  });
  const ref = { version, candidate, planSha256: sha(planBytes) };
  const resultsBytes = bytes({
    schema: 'fundlix-release-case-results@1',
    version,
    candidateSha: candidate,
    planSha256: ref.planSha256,
    rows: Array.from({ length: 10 }, (_, i) => {
      const runId = 'synthetic-run-' + i;
      const answerSha256 = sha(riskFree + i);
      const waiting = unknown && i === 9;
      return {
        caseId: 'fixture-' + i,
        runId,
        dispatch: waiting ? 'unknown' : 'sent',
        original: waiting ? null : { runId, answerSha256 },
        eval: waiting
          ? { verdict: 'unscored', answerSha256: null, rubricSha256: null }
          : {
              verdict: i === 8 ? 'fail' : 'pass',
              answerSha256,
              rubricSha256: sha('fake rubric ' + i)
            }
      };
    })
  });
  const transcript = Buffer.concat([
    bytes({ phase: 'stage_connect', event: 'end', result: 'ok', hidden: riskFree }),
    bytes({ phase: 'open_eval', event: 'end', result: 'ok', hidden: riskFree }),
    bytes({
      phase: unknown ? 'waiting' : 'complete',
      code: unknown ? 'SUBMISSION_UNKNOWN' : 'BATCH_OBSERVED',
      next: unknown ? 'READ_SAME_RUNS_ONLY' : 'REPORT_RESULTS',
      denominator: 10,
      counts: {
        sent: unknown ? null : 10,
        confirmedSent: unknown ? 9 : 10,
        originals: unknown ? 9 : 10,
        qualified: unknown ? 8 : 9,
        unknown: unknown ? 1 : 0
      },
      inventoryKey: sha('fake inventory'),
      observerKey: sha('fake observer'),
      observerRevision: 'f'.repeat(40),
      hidden: riskFree
    })
  ]);
  return { ref, evidence: { planBytes, resultsBytes, stageTranscript: transcript } };
}
function root(t) {
  const out = resolve('test-output');
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const work = mkdtempSync(join(out, 'pr635-synthetic-stage-hook-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const snapshotRoot = join(work, 'trusted-fixture');
  mkdirSync(snapshotRoot, { mode: 0o700 });
  const configFile = join(work, 'local-registered-hook.json');
  writeFileSync(configFile, bytes({ schema: 'fundlix-release-stage-hook@1', snapshotRoot }), {
    mode: 0o600
  });
  return { snapshotRoot, configFile };
}
function persist(folder, { ref, evidence }) {
  const dest = join(folder, snapshotKey(ref));
  mkdirSync(dest, { mode: 0o700 });
  for (const [filename, b] of [
    ['stage-run.jsonl', evidence.stageTranscript],
    ['plan.json', evidence.planBytes],
    ['case-results.json', evidence.resultsBytes]
  ])
    writeFileSync(join(dest, filename), b, { mode: 0o600 });
  return dest;
}
const hookPath = fileURLToPath(new URL('./release-stage-hook.mjs', import.meta.url));

test('two independently bound versions preserve completed and unknown state using one registered hook', (t) => {
  const { snapshotRoot, configFile } = root(t);
  const a = batch('2.7.4', '1'.repeat(40));
  const b = batch('11.0.1', '2'.repeat(40), { unknown: true });
  const originalKey = snapshotKey(a.ref);
  assert.notEqual(originalKey, snapshotKey(b.ref));
  assert.equal(observePersistedStage(a.ref, configFile).code, 'STAGE_SNAPSHOT_PENDING');
  persist(snapshotRoot, a);
  persist(snapshotRoot, b);
  const first = observePersistedStage(a.ref, configFile);
  const second = observePersistedStage(b.ref, configFile);
  assert.deepEqual(first.counts, {
    sent: 10,
    confirmedSent: 10,
    originals: 10,
    qualified: 9,
    unknown: 0
  });
  assert.equal(first.code, 'BATCH_OBSERVED');
  assert.equal(first.releaseEligible, false);
  assert.equal(first.reviewFingerprint, undefined);
  assert.deepEqual(second.counts, {
    sent: null,
    confirmedSent: 9,
    originals: 9,
    qualified: 8,
    unknown: 1
  });
  assert.equal(second.code, 'SUBMISSION_UNKNOWN');
  assert.equal(second.next, 'READ_SAME_RUNS_ONLY');
  assert.deepEqual(observePersistedStage(b.ref, configFile), second);
  assert.doesNotMatch(JSON.stringify([first, second]), new RegExp(riskFree));
  const child = spawnSync(process.execPath, [hookPath, configFile], {
    input: bytes(b.ref),
    encoding: 'utf8'
  });
  assert.equal(child.status, 0);
  assert.deepEqual(JSON.parse(child.stdout), second);
});

test('partial Stage transcript and mismatched snapshots never become a terminal', () => {
  const a = batch('2.7.4', '1'.repeat(40));
  const b = batch('11.0.1', '2'.repeat(40), { unknown: true });
  assert.throws(
    () =>
      readStageSnapshot(a.ref, {
        ...a.evidence,
        stageTranscript: a.evidence.stageTranscript.subarray(0, -1)
      }),
    /STAGE_TRANSCRIPT_INCOMPLETE/
  );
  assert.throws(
    () =>
      readStageSnapshot(a.ref, {
        ...a.evidence,
        resultsBytes: b.evidence.resultsBytes
      }),
    /STAGE_SNAPSHOT_BINDING_MISMATCH/
  );
  assert.throws(
    () =>
      readStageSnapshot(a.ref, {
        ...a.evidence,
        stageTranscript: b.evidence.stageTranscript
      }),
    /STAGE_SNAPSHOT_NOT_SYNCHRONIZED/
  );
});

test('redacted history or runner terminal without its exact result export never authorizes publication', () => {
  const { ref, evidence } = batch('2.7.4', '1'.repeat(40));
  const record = readStageSnapshot(ref, { ...evidence, stageTranscript: null });
  assert.equal(record.code, 'STAGE_REDACTED_RESULTS_ONLY');
  assert.equal(record.releaseEligible, false);
  const terminal = readStageSnapshot(ref, { stageTranscript: evidence.stageTranscript });
  assert.equal(terminal.code, 'STAGE_RESULT_EXPORT_PENDING');
  assert.equal(terminal.releaseEligible, false);
});

test('preflight block and lifecycle communication errors remain distinct from success and print no private input', (t) => {
  const { configFile, snapshotRoot } = root(t);
  const a = batch('2.7.4', '1'.repeat(40));
  const dest = persist(snapshotRoot, a);
  writeFileSync(
    join(dest, 'stage-run.jsonl'),
    bytes({
      phase: 'blocked',
      code: 'STAGE_CONNECT_TIMED_OUT',
      next: 'CHECK_STAGE_REGISTRATION',
      denominator: 10,
      counts: null,
      detail: riskFree
    })
  );
  const hook = (inBytes) =>
    spawnSync(process.execPath, [hookPath, configFile], { input: inBytes, encoding: 'utf8' });
  const blocked = hook(bytes(a.ref));
  assert.equal(blocked.status, 0);
  assert.equal(JSON.parse(blocked.stdout).code, 'STAGE_CONNECT_TIMED_OUT');
  assert.equal(JSON.parse(blocked.stdout).counts, null);
  assert.doesNotMatch(blocked.stdout + blocked.stderr, new RegExp(riskFree));
  const malformed = hook(Buffer.from('{' + riskFree));
  assert.equal(malformed.status, 0);
  assert.equal(JSON.parse(malformed.stdout).code, 'MANAGED_STAGE_READBACK_UNAVAILABLE');
  assert.doesNotMatch(malformed.stdout + malformed.stderr, new RegExp(riskFree));
  const unrelated = batch('7.7.7', 'a'.repeat(40));
  symlinkSync(dest, join(snapshotRoot, snapshotKey(unrelated.ref)));
  assert.throws(() => observePersistedStage(unrelated.ref, configFile), /INVALID_SNAPSHOT_PATH/);
});

test('the existing release-flow can observe but cannot use this hook as the publication verifier', async (t) => {
  const { snapshotRoot, configFile } = root(t);
  const a = batch('2.7.4', '1'.repeat(40));
  const b = batch('11.0.1', '2'.repeat(40), { unknown: true });
  persist(snapshotRoot, a);
  persist(snapshotRoot, b);
  let publisherCalls = 0;
  const byVersion = new Map([a, b].map(({ ref }) => [ref.version, ref]));
  const hooks = {
    prepare: ({ version }) => ({ code: 'CANDIDATE_READY', ...byVersion.get(version) }),
    stage: (ref) => observePersistedStage(ref, configFile),
    publish: () => {
      publisherCalls++;
    }
  };
  assert.equal((await runRelease(a.ref.version, hooks)).code, 'STAGE_QUALIFICATION_NOT_MET');
  assert.equal((await runRelease(b.ref.version, hooks)).code, 'SUBMISSION_UNKNOWN');
  assert.equal(publisherCalls, 0);
});

test('tiered snapshot binds frozen size and records runtime and scoring separately without authorizing', () => {
  const version = '4.5.6',
    candidate = '1'.repeat(40);
  for (const total of [10, 20, 30]) {
    const seed = batch(version, candidate);
    const p = JSON.parse(seed.evidence.planBytes);
    p.schema = 'fundlix-release-preflight-plan@3';
    p.questionCount = total;
    p.profile.maxRequestsPerVersion = 200;
    const quotas = {
      10: { fixed: 3, seeded: 3, change: 4 },
      20: { fixed: 4, seeded: 5, change: 11 },
      30: { fixed: 6, seeded: 6, change: 18 }
    }[total];
    const { fixed, seeded } = quotas;
    Object.assign(p, {
      minPassRateBps: 9000,
      minQualified: Math.ceil(total * 0.9),
      caseGroups: quotas
    });
    p.cases = Array.from({ length: total }, (_, i) => ({
      ...p.cases[0],
      caseId: 'fixture-' + i,
      group: i < fixed ? 'fixed' : i < fixed + seeded ? 'seeded' : 'change',
      rubricSha256: sha('rubric' + i)
    }));
    Object.assign(p, fixtureSelection(p.cases));
    const planBytes = bytes(p),
      planSha256 = sha(planBytes),
      ref = {
        version,
        candidate,
        planSha256,
        questionCount: total,
        minPassRateBps: p.minPassRateBps,
        minQualified: p.minQualified
      };
    const original = JSON.parse(seed.evidence.resultsBytes);
    const rows = p.cases.map((k, i) => {
      const runId = 'synthetic-run-' + i,
        answerSha256 = sha('original' + i);
      return {
        caseId: k.caseId,
        runId,
        dispatch: 'sent',
        original: { runId, answerSha256 },
        eval: { verdict: i === 0 ? 'blocked' : 'pass', answerSha256, rubricSha256: k.rubricSha256 }
      };
    });
    const resultsBytes = bytes({ ...original, planSha256, rows });
    const term = {
      ...ref,
      phase: 'complete',
      code: 'BATCH_OBSERVED',
      next: 'REPORT_RESULTS',
      denominator: total,
      counts: {
        sent: total,
        confirmedSent: total,
        originals: total,
        qualified: total - 1,
        unknown: 0
      },
      inventoryKey: sha('inventory'),
      observerKey: sha('observer'),
      observerRevision: 'f'.repeat(40)
    };
    for (const runtimeHealthy of [true, false, undefined]) {
      const out = readStageSnapshot(ref, {
        planBytes,
        resultsBytes,
        stageTranscript: bytes({ ...term, runtimeHealthy })
      });
      assert.equal(out.releaseEligible, false);
      assert.equal(out.redline, 1);
      assert.equal(out.unscored, 0);
      assert.equal(out.runtimeHealthy, runtimeHealthy === true);
    }
    assert.throws(
      () =>
        readStageSnapshot(
          { ...ref, minPassRateBps: 10000, minQualified: total },
          { planBytes, resultsBytes }
        ),
      /BINDING_MISMATCH/
    );
    const { version: legacyVersion, candidate: legacyCandidate, planSha256: legacyPlan } = ref;
    const legacy = { version: legacyVersion, candidate: legacyCandidate, planSha256: legacyPlan };
    assert.throws(() => readStageSnapshot(legacy, { planBytes, resultsBytes }), /BINDING_MISMATCH/);
    assert.throws(
      () =>
        readStageSnapshot(ref, {
          planBytes,
          resultsBytes,
          stageTranscript: bytes({ ...term, denominator: 0 })
        }),
      /INVALID_STAGE_TRANSCRIPT/
    );
  }
});
