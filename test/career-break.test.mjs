import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { careerBreak } from '../src/finance/planning/career-break.mts';
const example = JSON.parse(readFileSync('fixtures/wealth-life/career-break.json', 'utf8'));
const run = (change) => careerBreak({ ...example, ...change });
test('the first failed month still covers living costs, with saving never double-counted', () => {
  const a = run({});
  assert.equal(a.status, 'bounded');
  assert.equal(a.maxMonths, 4);
  assert.equal(a.baselineGapCents, '24000000');
  assert.equal(a.trials[3].remainingCashCny, '36000.00');
  assert.equal(a.trials[3].gapIncreaseCents, '1200000');
  assert.deepEqual(a.firstFailure, {
    months: 5,
    remainingCashCny: '30000.00',
    skippedSavingsCents: '1500000',
    retirementGapCents: '25500000',
    gapIncreaseCents: '1500000',
    failed: ['retirement-gap']
  });
  const b = run({ floorCents: 4200000 });
  assert.equal(b.maxMonths, 3);
  assert.equal(b.firstFailure.months, 4);
  assert.deepEqual(b.firstFailure.failed, ['cash-floor']);
  assert.deepEqual(run({ floorCents: 3600000 }).firstFailure.failed, [
    'cash-floor',
    'retirement-gap'
  ]);
});
test('separate missing inputs, opening shortfall, zero months and right-censored windows', () => {
  assert.equal(run({ openingCashCents: null }).status, 'unknown');
  assert.deepEqual(careerBreak({}).missing.length, 5);
  assert.equal(run({ openingCashCents: 2999999 }).status, 'below-floor-at-start');
  assert.equal(run({ openingCashCents: 3000000 }).maxMonths, 0);
  const max = run({ monthlyNetExpenseCents: 0, allowedGapIncreaseCents: 3600000 });
  assert.equal(max.maxMonths, null);
  assert.equal(max.atLeastMonths, 12);
  const none = run({ retirement: { ...example.retirement, currentAge: 60 } });
  assert.equal(none.atLeastMonths, 0);
  assert.equal(none.status, 'horizon-reached');
});
test('a funded surplus absorbs skipped deposits before a gap appears', () => {
  const r = run({
    retirement: { ...example.retirement, availableRetirementPrincipal: '429000' },
    allowedGapIncreaseCents: 0
  });
  assert.equal(r.maxMonths, 3);
  assert.equal(r.trials[2].skippedSavingsCents, '900000');
  assert.equal(r.trials[2].gapIncreaseCents, '0');
  assert.equal(r.firstFailure.gapIncreaseCents, '300000');
  assert.throws(() => run({ retirement: { ...example.retirement, savingPause: {} } }));
  assert.throws(() => run({ monthlyNetExpenseCents: -1 }));
  assert.throws(() => run({ floorCents: 0.5 }));
});
test('offline example can be replayed from its input without side effects', () => {
  const cli = (arg, input) =>
    spawnSync(process.execPath, ['src/finance/planning/career-break-cli.mts', arg], {
      env: {},
      encoding: 'utf8',
      input
    });
  const a = cli('--example');
  assert.equal(a.status, 0, a.stderr);
  assert.equal(cli('-', JSON.stringify(JSON.parse(a.stdout).input)).stdout, a.stdout);
  assert.equal(cli('-', '{"private":"sample"}').status, 1);
});
