import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { canonical, digest } from '../src/session/codec.mts';

const root = fileURLToPath(new URL('../', import.meta.url));
const entry = 'src/finance/planning/retirement-review-cli.mts';
const implementation = 'src/finance/planning/retirement-gap.mts';
const manifest = 'fixtures/wealth-life/retirement-review-pack.v1.json';
const fixture = 'fixtures/wealth-life/reference-cases.v1.json';
const run = (cwd, args, input) =>
  spawnSync(process.execPath, ['--no-experimental-sqlite', entry, ...args], {
    cwd,
    encoding: 'utf8',
    env: { TZ: 'UTC' },
    input: input === undefined ? undefined : JSON.stringify(input)
  });
function ok(r) {
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  return JSON.parse(r.stdout);
}
function fails(r, code) {
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim(), code);
}
const preview = (cwd, scenario) => ok(run(cwd, ['preview', scenario]));
const confirm = (cwd, p, d = p.previewSha256) => run(cwd, ['confirm', '-', '--approve', d], p);
const read = (cwd, receipt, d = receipt.receiptSha256) =>
  run(cwd, ['read', '-', '--sha256', d], receipt);

function isolated(t) {
  const path = mkdtempSync(join(root, '.planning-review-test-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  for (const d of ['src/finance/planning', 'src/session', 'fixtures/wealth-life'])
    mkdirSync(join(path, d), { recursive: true });
  for (const file of [
    entry,
    implementation,
    manifest,
    fixture,
    'src/finance/planning/retirement-example.mts',
    'src/finance/planning/retirement-review.mts',
    'src/session/codec.mts'
  ])
    cpSync(join(root, file), join(path, file));
  return path;
}
function setPack(directory, mutate) {
  const file = join(directory, manifest);
  const conf = JSON.parse(readFileSync(file, 'utf8'));
  mutate(conf);
  writeFileSync(file, JSON.stringify(conf));
}

test('case preview, explicit manual confirmation and historical read run in separate offline CLI processes', () => {
  const p = preview(root, 'pause-first-year');
  assert.equal(p.source.kind, 'synthetic');
  assert.equal(p.source.caseId, 'pension-bridge');
  assert.equal(
    p.source.sha256,
    createHash('sha256')
      .update(readFileSync(join(root, fixture)))
      .digest('hex')
  );
  assert.equal(p.rules.version, '1');
  assert.equal(p.question.revision, 1);
  assert.deepEqual(p.permissions, []);
  assert.equal(p.input.availableRetirementPrincipal, '180000');
  assert.deepEqual(p.input.savingPause, {
    firstMonth: 1,
    lastMonth: 12,
    livingCostsFundedSeparately: true
  });
  assert.equal('outcome' in p, false);
  fails(run(root, ['confirm', '-'], p), 'PLAN_REVIEW_USAGE');
  fails(confirm(root, p, p.rules.ruleSha256), 'PLAN_REVIEW_CONFIRMATION_REQUIRED');
  const receipt = ok(confirm(root, p));
  assert.deepEqual(receipt.preview, p);
  assert.equal(receipt.outcome.gapCents, '27600000');
  assert.equal(receipt.outcome.projectedPrincipalCents, '50400000');
  assert.deepEqual(
    receipt.outcome.pausedMonths,
    Array.from({ length: 12 }, (_, i) => i + 1)
  );
  const history = ok(read(root, receipt));
  assert.equal(history.recalculated, false);
  assert.equal(history.localRules, 'matches-record');
  assert.deepEqual(history.receipt, receipt);
  assert.deepEqual(ok(confirm(root, p)), receipt);
});

test('new interview wording needs a new preview but keeps financial inputs, rule digest and output identical', (t) => {
  const cwd = isolated(t);
  const old = preview(cwd, 'baseline');
  const oldReceipt = ok(confirm(cwd, old));
  setPack(cwd, (p) => {
    p.question.revision += 1;
    p.question.text = '独立合成试验：只修改这句问法。';
  });
  fails(confirm(cwd, old), 'PLAN_REVIEW_PREVIEW_STALE');
  const next = preview(cwd, 'baseline');
  assert.notEqual(next.previewSha256, old.previewSha256);
  assert.notEqual(next.question.templateSha256, old.question.templateSha256);
  assert.deepEqual(next.rules, old.rules);
  assert.deepEqual(next.input, old.input);
  assert.deepEqual(ok(confirm(cwd, next)).outcome, oldReceipt.outcome);
  assert.deepEqual(ok(read(cwd, oldReceipt)).receipt, oldReceipt);
});

test('rule bytes not in the reviewed manifest fail; a new reviewed rule cannot overwrite an accepted receipt', (t) => {
  const cwd = isolated(t);
  const old = preview(cwd, 'baseline');
  const original = ok(confirm(cwd, old));
  const file = join(cwd, implementation);
  const before = readFileSync(file, 'utf8');
  const after = before.replace(
    'const spending = cents(i.monthlySpending);',
    'const spending = cents(i.monthlySpending) + 100n;'
  );
  assert.notEqual(after, before);
  writeFileSync(file, after);
  fails(run(cwd, ['preview', 'baseline']), 'PLAN_REVIEW_RULE_BYTES_CHANGED');
  assert.equal(ok(read(cwd, original)).localRules, 'unavailable');

  // A hypothetical new reviewed package exists only in this disposable test directory.
  setPack(cwd, (p) => {
    p.rules.version = '2';
    p.rules.implementationSha256 = createHash('sha256').update(after).digest('hex');
  });
  fails(confirm(cwd, old), 'PLAN_REVIEW_PREVIEW_STALE');
  const next = preview(cwd, 'baseline');
  assert.notEqual(next.rules.ruleSha256, old.rules.ruleSha256);
  assert.deepEqual(next.question, old.question);
  assert.deepEqual(next.input, old.input);
  assert.equal(ok(confirm(cwd, next)).outcome.gapCents, '24012000');
  const history = ok(read(cwd, original));
  assert.equal(history.localRules, 'different-version');
  assert.equal(history.recalculated, false);
  assert.equal(history.receipt.outcome.gapCents, '24000000');
});

test('disable stops preview and confirmation but preserves the pinned historical receipt', (t) => {
  const cwd = isolated(t);
  const p = preview(cwd, 'baseline');
  const receipt = ok(confirm(cwd, p));
  setPack(cwd, (x) => {
    x.enabled = false;
  });
  fails(run(cwd, ['preview', 'baseline']), 'PLAN_REVIEW_DISABLED');
  fails(confirm(cwd, p), 'PLAN_REVIEW_DISABLED');
  const history = ok(read(cwd, receipt));
  assert.equal(history.newSelection, 'disabled');
  assert.equal(history.localRules, 'matches-record');
  assert.equal(history.recalculated, false);
  assert.deepEqual(history.receipt, receipt);
});

test('a self-rehashed preview cannot request privileges, choose arbitrary code, or alter the reviewed dataset', () => {
  const p = preview(root, 'baseline');
  for (const edit of [
    (x) => {
      x.permissions = ['network'];
    },
    (x) => {
      x.tool = 'another-program';
    },
    (x) => {
      x.rules.executable = 'anything.mts';
    },
    (x) => {
      x.input.provider = 'custom';
    },
    (x) => {
      x.source.path = 'any-private-path.json';
    },
    (x) => {
      x.input.monthlySaving = '3001';
    }
  ]) {
    const x = structuredClone(p);
    edit(x);
    const { previewSha256: original, ...body } = x;
    x.previewSha256 = digest(canonical(body));
    assert.notEqual(x.previewSha256, original);
    const r = confirm(root, x);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stdout, '');
    assert.match(r.stderr.trim(), /^PLAN_REVIEW_(INVALID_PREVIEW|PREVIEW_STALE)$/);
  }
});

test('read fails closed if a checksum changes, including a rehashed changed result pinned to the original receipt', () => {
  const p = preview(root, 'baseline');
  const receipt = ok(confirm(root, p));
  const changed = structuredClone(receipt);
  changed.outcome.gapCents = '23999999';
  fails(read(root, changed), 'PLAN_REVIEW_INVALID_RECEIPT');
  const { receiptSha256: original, ...body } = changed;
  changed.receiptSha256 = digest(canonical(body));
  fails(read(root, changed, original), 'PLAN_REVIEW_INVALID_RECEIPT');
});

test('two pinned synthetic receipt files compare in cents and in user-specified order without writes', (t) => {
  const cwd = isolated(t);
  const baseline = ok(confirm(cwd, preview(cwd, 'baseline')));
  const pause = ok(confirm(cwd, preview(cwd, 'pause-first-year')));
  const save = (name, receipt) => writeFileSync(join(cwd, name), JSON.stringify(receipt));
  save('base.json', baseline);
  save('pause.json', pause);
  const compare = (a, ah, b, bh) => run(cwd, ['compare', a, ah, b, bh]);
  const before = readFileSync(join(cwd, 'base.json'));
  const after = readFileSync(join(cwd, 'pause.json'));
  const result = ok(
    compare('base.json', baseline.receiptSha256, 'pause.json', pause.receiptSha256)
  );
  assert.equal(result.status, 'comparable');
  assert.equal(result.direction, 'right-minus-left');
  assert.equal(result.currency, 'CNY');
  assert.equal(result.unit, 'cents');
  assert.equal(result.recalculated, false);
  assert.equal(result.left.receiptSha256, baseline.receiptSha256);
  assert.equal(result.right.source.kind, 'synthetic');
  assert.deepEqual(result.difference, {
    gapCents: '3600000',
    projectedPrincipalCents: '-3600000',
    requiredPrincipalCents: '0'
  });
  assert.equal(
    ok(compare('pause.json', pause.receiptSha256, 'base.json', baseline.receiptSha256)).difference
      .gapCents,
    '-3600000'
  );
  assert.equal(
    ok(compare('base.json', baseline.receiptSha256, 'base.json', baseline.receiptSha256)).difference
      .gapCents,
    '0'
  );
  assert.deepEqual(readFileSync(join(cwd, 'base.json')), before);
  assert.deepEqual(readFileSync(join(cwd, 'pause.json')), after);
  fails(
    compare('base.json', baseline.receiptSha256, 'pause.json', baseline.receiptSha256),
    'PLAN_REVIEW_INVALID_RECEIPT'
  );
  fails(
    compare('base.json', pause.receiptSha256, 'pause.json', pause.receiptSha256),
    'PLAN_REVIEW_INVALID_RECEIPT'
  );
  save('edited.json', { ...pause, outcome: { ...pause.outcome, gapCents: '0' } });
  fails(
    compare('base.json', baseline.receiptSha256, 'edited.json', pause.receiptSha256),
    'PLAN_REVIEW_INVALID_RECEIPT'
  );
});

test('historical comparison separates interview wording from source, baseline and rule changes', (t) => {
  const cwd = isolated(t);
  const packPath = join(cwd, manifest),
    originalPack = readFileSync(packPath);
  const first = ok(confirm(cwd, preview(cwd, 'baseline')));
  writeFileSync(join(cwd, 'first.json'), JSON.stringify(first));
  const compare = (other) => {
    writeFileSync(join(cwd, 'other.json'), JSON.stringify(other));
    return ok(
      run(cwd, ['compare', 'first.json', first.receiptSha256, 'other.json', other.receiptSha256])
    );
  };
  setPack(cwd, (p) => {
    p.question.revision += 1;
    p.question.text = '这次只改了访谈文字。';
  });
  assert.equal(compare(ok(confirm(cwd, preview(cwd, 'baseline')))).difference.gapCents, '0');
  setPack(cwd, (p) => {
    p.rules.version = '2';
  });
  const differentRules = compare(ok(confirm(cwd, preview(cwd, 'baseline'))));
  assert.equal(differentRules.status, 'not-comparable');
  assert.ok(differentRules.reasons.includes('different-rules'));
  assert.ok(!('difference' in differentRules));
  writeFileSync(packPath, originalPack);
  const sourceFile = join(cwd, fixture);
  const source = JSON.parse(readFileSync(sourceFile, 'utf8'));
  source.households.find((h) => h.id === 'pension-bridge').retirement.untilAge += 1;
  writeFileSync(sourceFile, JSON.stringify(source));
  const differentHorizon = compare(ok(confirm(cwd, preview(cwd, 'baseline'))));
  assert.deepEqual(differentHorizon.reasons, ['different-source', 'different-baseline-or-horizon']);
  assert.ok(!('difference' in differentHorizon));
  rmSync(packPath);
  const unavailable = compare(first);
  assert.deepEqual(unavailable.reasons, ['recorded-rules-not-currently-verifiable']);
  assert.ok(!('difference' in unavailable));
});
