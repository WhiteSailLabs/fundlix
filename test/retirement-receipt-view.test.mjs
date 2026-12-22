import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { digest } from '../src/portfolio-ledger/model.mts';
import { readRegionalReceipt } from '../src/finance/planning/retirement-receipt-view.mts';

const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/wealth-life/region.json', import.meta.url))
);
const noCalculator =
  'data:text/javascript,' +
  encodeURIComponent(`
  import { registerHooks } from 'node:module';
  registerHooks({load(url, context, next) {
    if (/\\/retirement-(?:region|scenarios)\\.mts$/.test(url)) throw Error('calculator unavailable in archive view');
    return next(url, context);
  }});
`);
function run(args, data, unavailable = false) {
  return spawnSync(
    process.execPath,
    [
      ...(unavailable ? ['--import', noCalculator] : []),
      'src/finance/planning/retirement-scenarios-cli.mts',
      ...args
    ],
    { input: JSON.stringify(data), encoding: 'utf8', env: {} }
  );
}
function fixtureReceipt(input) {
  const result = run(['region', '-'], input);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
const reseal = (raw) => {
  const { sha256: _, ...payload } = raw;
  return { ...payload, sha256: digest(payload) };
};

test('saved A/B decisions are readable with the calculator unavailable; this is not a recomputation', () => {
  for (const [on, rev, cents] of [
    ['2026-12-31', 'A', '24000000'],
    ['2027-01-01', 'B', '22800000']
  ]) {
    const receipt = fixtureReceipt({ ...fixture, effectiveOn: on });
    const pin = receipt.sha256;
    assert.equal(run(['verify', '-', pin], receipt).status, 0);
    assert.notEqual(run(['verify', '-', pin], receipt, true).status, 0);
    const result = run(['read-region', '-', pin], receipt, true);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      status: 'stored-not-recalculated',
      basis: 'synthetic-cohort',
      receiptSha256: pin,
      asOf: fixture.asOf,
      effectiveOn: on,
      rule: {
        region: fixture.region,
        revision: rev,
        source: receipt.result.rule.source,
        sha256: receipt.result.ruleSha256
      },
      gapCents: cents,
      currency: 'CNY',
      unit: 'cents'
    });
    assert.doesNotMatch(result.stdout, /projectedPrincipalCents|monthlySpendingCents|periods/);
  }
});

test('wrong or missing external pins, a changed rule or invalid receipt do not produce a historical result', () => {
  const receipt = fixtureReceipt(fixture),
    oldPin = receipt.sha256;
  const changed = structuredClone(receipt);
  changed.result.result.gapCents = '17';
  assert.throws(() => readRegionalReceipt(changed, oldPin));
  assert.throws(() => readRegionalReceipt(reseal(changed), oldPin));
  const changedRule = structuredClone(receipt);
  changedRule.result.rule.revision = 'NEW';
  const rehashed = reseal(changedRule);
  assert.throws(() => readRegionalReceipt(rehashed, rehashed.sha256));
  for (const item of [
    { ...receipt, method: 'project' },
    { ...receipt, unit: 'yuan' },
    { ...receipt, schemaVersion: 'retirement-scenario@999' }
  ]) {
    const invalid = reseal(item);
    assert.throws(() => readRegionalReceipt(invalid, invalid.sha256));
  }
  for (const args of [
    ['read-region', '-'],
    ['read-region', '-', 'not-a-pin']
  ]) {
    const failed = run(args, receipt, true);
    assert.equal(failed.status, 1);
    assert.equal(failed.stdout, '');
    assert.doesNotMatch(failed.stderr, /DEMO-BAY|24000000/);
  }
});
