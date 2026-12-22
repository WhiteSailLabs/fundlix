import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { fixtureSelection } from './fixtures/frozen-tier-selection.mjs';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const runner = fileURLToPath(new URL('../scripts/release-render-intent.mjs', import.meta.url));
function input(t, version, topic, tier) {
  const out = resolve('test-output');
  mkdirSync(out, { recursive: true });
  const d = mkdtempSync(join(out, 'review-intent-fixture-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const save = (name, payload) => {
    const value = JSON.stringify(payload);
    const path = join(d, name);
    writeFileSync(path, value, { mode: 0o600 });
    return { path, sha256: sha(value) };
  };
  const candidateSha = 'c'.repeat(40),
    base = '1'.repeat(40);
  const planned = tier ?? 10;
  const { fixed, seeded, change } = {
    10: { fixed: 3, seeded: 3, change: 4 },
    20: { fixed: 4, seeded: 5, change: 11 },
    30: { fixed: 6, seeded: 6, change: 18 }
  }[planned];
  const cases = Array.from({ length: planned }, (_, i) => ({
    caseId: 'test-' + i,
    group: i < fixed ? 'fixed' : i < fixed + seeded ? 'seeded' : 'change',
    rubricVersion: '2',
    promptSha256: sha(topic + ' ' + i),
    rubricSha256: sha('test rubric ' + i)
  }));
  const plan = save('plan.json', {
    schema: tier ? 'fundlix-release-preflight-plan@3' : 'fundlix-release-preflight-plan@2',
    ...(tier
      ? {
          questionCount: tier,
          minPassRateBps: 9000,
          minQualified: Math.ceil(tier * 0.9),
          caseGroups: { fixed, seeded, change },
          ...fixtureSelection(cases),
          changeCoverage: []
        }
      : {}),
    version,
    previousTag: 'v1.0.0',
    previousSha: base,
    candidateSha,
    candidateTree: 'a'.repeat(40),
    profile: {
      model: 'gpt-6.3-astra',
      maxRequestsPerCase: 1,
      maxRequestsPerVersion: version.startsWith('42.') ? 200 : 100
    },
    cases
  });
  const rows = cases.map((c, i) => ({
    caseId: c.caseId,
    runId: 'input-run-' + i,
    dispatch: 'sent',
    original: {
      runId: 'input-run-' + i,
      answerSha256: sha('test answer ' + i)
    },
    eval: {
      verdict: 'pass',
      answerSha256: sha('test answer ' + i),
      rubricSha256: c.rubricSha256
    }
  }));
  const tasks = save('tasks.json', {
    tasks: rows.map((r) => ({ caseId: r.caseId, runId: r.runId }))
  });
  const artifact = { id: 45, headSha: candidateSha, tarSha256: 'd'.repeat(64) };
  const bundle = save('bundle.json', {
    candidate: {
      repo: 'hpoenixf/fundlix',
      branch: 'release/' + version,
      version,
      sha: candidateSha
    },
    artifact,
    files: { plan, tasks }
  });
  const template = save('template.json', {
    publish: true,
    version,
    candidateSha,
    notes:
      'Sent __SENT__, originals __ORIGINALS__, qualified __QUALIFIED__, observer __EVAL_REV__.',
    deploymentAsset: { artifactId: artifact.id, sha256: artifact.tarSha256 }
  });
  const result = (values) =>
    save('case-results.json', {
      schema: 'fundlix-release-case-results@1',
      version,
      candidateSha,
      planSha256: plan.sha256,
      rows: values
    });
  const call = (r, opt = 'e'.repeat(40)) =>
    spawnSync(
      process.execPath,
      [runner, template.path, bundle.path, plan.path, tasks.path, r.path, opt],
      { encoding: 'utf8' }
    );
  return { call, result, rows };
}
test('different versions and question contents render review-only without placeholders', (t) => {
  for (const [version, topic] of [
    ['3.7.4', '保险'],
    ['42.2.19', '退休预算']
  ]) {
    const f = input(t, version, topic),
      r = f.call(f.result(f.rows));
    assert.equal(r.status, 0, r.stderr);
    const x = JSON.parse(r.stdout);
    assert.equal(x.publish, false);
    assert.equal(x.version, version);
    assert.match(x.notes, /Sent 10, originals 10, qualified 10/);
  }
});
test('wrong Run, incomplete fixture, and invalid observer fail with bounded output', (t) => {
  const f = input(t, '3.7.4', '合成');
  let incomplete = structuredClone(f.rows);
  incomplete[0] = {
    ...incomplete[0],
    dispatch: 'unknown',
    original: null,
    eval: { verdict: 'unscored', answerSha256: null, rubricSha256: null }
  };
  for (const [r, code] of [
    [
      f.call(f.result([{ ...f.rows[0], runId: 'unexpected' }, ...f.rows.slice(1)])),
      'RESULT_RUN_IDS_DO_NOT_MATCH_FREEZE'
    ],
    [f.call(f.result(incomplete)), 'BATCH_INCOMPLETE_OR_UNKNOWN'],
    [f.call(f.result(f.rows), 'not-a-revision'), 'NEED_EXACT_PUBLIC_OBSERVER_REVISION']
  ]) {
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
    assert.equal(JSON.parse(r.stderr).code, code);
  }
});

test('tiered publication notes respect exact 90%, zero unknown, unscored and redline', (t) => {
  for (const n of [10, 20, 30]) {
    const { call, result, rows } = input(t, '3.7.5', 'offline example', n);
    for (const row of rows.slice(0, n / 10)) row.eval.verdict = 'fail';
    const good = call(result(rows));
    assert.equal(good.status, 0, good.stderr);
    assert.equal(JSON.parse(good.stdout).publish, false);
    assert.match(JSON.parse(good.stdout).notes, new RegExp('qualified ' + (n * 9) / 10));
    rows[n / 10].eval.verdict = 'fail';
    assert.equal(call(result(rows)).status, 2);
    rows[n / 10].eval.verdict = 'pass';
    rows[0].eval.verdict = 'blocked';
    assert.equal(call(result(rows)).status, 2);
    rows[0].eval = { verdict: 'unscored', answerSha256: null, rubricSha256: null };
    assert.equal(call(result(rows)).status, 2);
  }
});
