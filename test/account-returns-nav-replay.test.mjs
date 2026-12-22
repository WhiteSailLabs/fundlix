import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const folder = new URL('../examples/account-returns-nav/', import.meta.url);
test('documented, unadjusted quarter-end NAVs and cash dividend reproduce the two hypothetical ledgers', () => {
  const s = JSON.parse(readFileSync(new URL('observations.v1.json', folder), 'utf8'));
  assert.deepEqual(
    s.nav.map((p) => [p.asOf, p.quarterlyReportPublishedOn, p.yuanPerUnit]),
    [
      ['2025-03-31', '2025-04-22', '4.0076'],
      ['2025-06-30', '2025-07-21', '4.1009'],
      ['2025-09-30', '2025-10-28', '4.8120']
    ]
  );
  assert.equal(s.cashDistribution.yuanPerTenUnits, '0.600');
  assert.equal(s.cashDistribution.paymentOn, '2025-07-17');
  for (const o of [...s.nav, s.cashDistribution])
    assert.equal(new URL(o.source).hostname, 'www.sse.com.cn');
  const cmd = spawnSync(process.execPath, [new URL('replay.mjs', folder).pathname], {
    encoding: 'utf8'
  });
  assert.equal(cmd.status, 0, cmd.stderr);
  const r = JSON.parse(cmd.stdout);
  assert.equal(r.distributionRetainedCents, 1200);
  assert.equal(r.omittedCashDividend.closingCents, 96240);
  assert.equal(r.correctedAccount.closingCents, 97440);
  assert.equal(r.correctedAccount.investorCashflows.length, 3);
  for (const [testRun, twr, xirr] of [
    [r.omittedCashDividend, 0.2007186345942709, 0.5720045707418759],
    [r.correctedAccount, 0.215690188641581, 0.6237587261148587]
  ]) {
    assert.ok(Math.abs(testRun.twrPeriod - twr) < 1e-12);
    assert.ok(Math.abs(testRun.xirrAnnual - xirr) < 1e-12);
  }
});
