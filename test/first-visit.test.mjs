import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { blank, summarize } from '../scripts/acceptance/first-visit.mjs';

const session = () => {
  const study = blank();
  study.version = 'a'.repeat(64);
  for (const row of study.visits)
    Object.assign(row, {
      eligible: true,
      language: 'zh-CN',
      device: 'mobile',
      opened: true,
      evidence: true,
      explained: true,
      repeated: null,
      seconds: 30,
      help: 'none',
      blocker: null
    });
  return study;
};

test('empty template has no assumed observations or result', () => {
  assert.equal(summarize(blank()).outcome, 'unobserved');
  const study = session();
  study.visits[0].explained = null;
  assert.equal(summarize(study).outcome, 'incomplete');
  study.visits[0].eligible = false;
  assert.equal(summarize(study).eligible, 4);
  assert.equal(summarize(study).outcome, 'incomplete');
});
test('savings starts its own empty cohort without changing the default fee exercise', () => {
  const cli = (...args) =>
    spawnSync(process.execPath, ['scripts/acceptance/first-visit.mjs', '--blank', ...args], {
      encoding: 'utf8'
    });
  assert.equal(JSON.parse(cli().stdout).exhibit, 'ivv');
  const study = JSON.parse(cli('savings').stdout);
  assert.equal(study.exhibit, 'savings');
  assert.equal(summarize(study).outcome, 'unobserved');
  assert.equal(summarize(study).eligible, 0);
  for (const args of [['unknown'], ['savings', 'extra']]) {
    const bad = cli(...args);
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, '');
  }
});

test('separate opens, evidence, prompts, explanations, timed finds and independent reproduction', () => {
  const study = session();
  study.visits[0].help = 'location';
  study.visits[0].repeated = true;
  study.visits[1].seconds = 31;
  study.visits[2].repeated = true;
  const result = summarize(study);
  assert.equal(result.opened, 5);
  assert.equal(result.evidence, 5);
  assert.equal(result.independent, 4);
  assert.equal(result.within30, 3);
  assert.equal(result.reproduced, 1);
  assert.equal(result.outcome, 'met');
  study.visits[2].explained = false;
  assert.equal(summarize(study).outcome, 'missed');
});
test('only a confirmed finding can have a time, and timing is optional', () => {
  const study = session();
  const row = study.visits[0];
  row.explained = null;
  for (const evidence of [false, null]) {
    row.evidence = evidence;
    row.seconds = 15;
    assert.throws(() => summarize(study), /Invalid observation/);
    row.seconds = null;
    assert.equal(summarize(study).evidence, 4);
  }
  row.evidence = true;
  assert.equal(summarize(study).within30, 4);
  row.seconds = 15;
  assert.equal(summarize(study).within30, 5);
});
test('no success for an unanswered prompt or by pooling a different exhibit', () => {
  const study = session();
  study.visits[0].help = null;
  assert.equal(summarize(study).outcome, 'incomplete');
  study.exhibit = 'savings';
  assert.equal(summarize(study).outcome, 'separate');
  assert.equal(summarize(study).within30, null);
});
test('reject duplicate participants, contradictory outcomes and unknown personal fields', () => {
  for (const bad of [
    { slot: 2 },
    { opened: false },
    { seconds: -1 },
    { evidence: false },
    { email: 'private@example.test' },
    { device: 'real-name' }
  ]) {
    const study = session();
    Object.assign(study.visits[0], bad);
    assert.throws(() => summarize(study));
  }
});
test('invalid input never echoes participant details or a partial tally', () => {
  const result = spawnSync(process.execPath, ['scripts/acceptance/first-visit.mjs'], {
    input: '{"name":"private@example.test"}',
    encoding: 'utf8'
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.stderr, /private@example/);
});
