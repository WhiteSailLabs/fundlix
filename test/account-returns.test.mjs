import test from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { accountReturns } from '../src/finance/planning/account-returns.mts';

const sample = () =>
  JSON.parse(
    readFileSync(
      new URL('../fixtures/wealth-life/account-return-top-up.json', import.meta.url),
      'utf8'
    )
  );
const near = (a, b, tolerance = 1e-10) => assert.ok(Math.abs(a - b) < tolerance, `${a} != ${b}`);
const get = (changes) => accountReturns({ ...sample(), ...changes });
test('top-up: period TWR and ACT/365 investor XIRR differ, with recalculable evidence', () => {
  const r = get({});
  near(r.twr.rate, -0.01);
  assert.equal(r.twr.status, 'computed');
  assert.deepEqual(
    r.twr.segments.map((s) => [
      s.startingCents,
      s.beforeFlowCents,
      s.externalNetCents,
      s.afterFlowCents
    ]),
    [
      [10000, 11000, 10000, 21000],
      [21000, 18900, 0, 18900]
    ]
  );
  assert.deepEqual(
    r.investorCashflows.map((f) => f.netCents),
    [-10000, -10000, 18900]
  );
  assert.equal(r.xirr.status, 'unique');
  near(r.xirr.annualRate, -0.07267736796613716, 1e-12);
  near(
    -10000 - 10000 / (1 + r.xirr.annualRate) ** (181 / 365) + 18900 / (1 + r.xirr.annualRate),
    0,
    1e-7
  );
  assert.ok(Math.abs(r.xirr.npvResidualCents) <= r.xirr.maxResidualCents);
});
test('XIRR does not require an intermediate mark; TWR explicitly withholds the estimate', () => {
  const r = get({ marks: [] });
  assert.equal(r.xirr.status, 'unique');
  assert.equal(r.twr.rate, null);
  assert.equal(r.twr.status, 'missing-boundary-valuation');
  assert.equal(r.twr.at, '2025-07-01');
});
test('no intervening cash in a 365-day year; leap day uses actual days not a rounded year', () => {
  const r = get({ cashflows: [], marks: [], closing: { date: '2026-01-01', valueCents: 11000 } });
  near(r.twr.rate, 0.1);
  near(r.xirr.annualRate, 0.1);
  const leap = get({
    cashflows: [],
    marks: [],
    opening: { date: '2024-01-01', valueCents: 10000 },
    closing: { date: '2025-01-01', valueCents: 11000 }
  });
  near(leap.twr.rate, 0.1);
  near(leap.xirr.annualRate, 1.1 ** (365 / 366) - 1);
});
test('same-day transfers are netted, not mistaken for extra earning periods', () => {
  const r = get({
    cashflows: [
      { date: '2025-07-01', direction: 'withdrawal', cents: 2000 },
      { date: '2025-07-01', direction: 'deposit', cents: 12000 }
    ]
  });
  assert.deepEqual(r, get({}));
  const flat = get({
    marks: [],
    cashflows: [
      { date: '2025-07-01', direction: 'withdrawal', cents: 2000 },
      { date: '2025-07-01', direction: 'deposit', cents: 2000 }
    ]
  });
  near(flat.twr.rate, 0.89);
});
test('all-redemption period ends at the pre-redemption mark; does not divide by an empty account', () => {
  const r = get({
    cashflows: [{ date: '2025-07-01', direction: 'withdrawal', cents: 11000 }],
    closing: { date: '2026-01-01', valueCents: 0 }
  });
  near(r.twr.rate, 0.1);
  assert.equal(r.twr.segments.length, 1);
  const z = get({ opening: { date: '2025-01-01', valueCents: 0 } });
  assert.equal(z.twr.status, 'zero-base');
  assert.equal(z.twr.rate, null);
  const openingZero = get({
    opening: { date: '2025-01-01', valueCents: 0 },
    closing: { date: '2026-01-01', valueCents: 0 },
    cashflows: [],
    marks: []
  });
  assert.equal(openingZero.xirr.status, 'no-root');
});
test('closing-day transfers reconstruct the pre-flow mark; reject inconsistent marks and out-of-period flows', () => {
  const f = { date: '2026-01-01', direction: 'withdrawal', cents: 1000 };
  const r = get({ cashflows: [f], marks: [], closing: { date: f.date, valueCents: 10000 } });
  near(r.twr.rate, 0.1);
  near(r.xirr.annualRate, 0.1);
  assert.throws(
    () => get({ cashflows: [f], marks: [{ date: f.date, valueCents: 1 }] }),
    /INCONSISTENT_CLOSING_MARK/
  );
  assert.throws(() => get({ cashflows: [{ ...f, date: '2025-01-01' }] }), /FLOW_OUTSIDE_PERIOD/);
});
test('multiple sign changes refuse to choose a root; internal trades, reinvestment or mixed-currency rows are not external cashflows', () => {
  const d = '2025-04-01',
    j = '2025-08-01';
  const r = get({
    cashflows: [
      { date: d, direction: 'withdrawal', cents: 23000 },
      { date: j, direction: 'deposit', cents: 13200 }
    ],
    marks: [
      { date: d, valueCents: 24000 },
      { date: j, valueCents: 2000 }
    ],
    closing: { date: '2026-01-01', valueCents: 0 }
  });
  assert.equal(r.xirr.status, 'multiple-root-risk');
  assert.equal(r.xirr.annualRate, null);
  assert.throws(() => get({ currency: 'JPY' }));
  for (const f of [
    { date: j, direction: 'buy', cents: 100 },
    { date: j, direction: 'dividend-reinvested', cents: 100 },
    { date: j, direction: 'deposit', cents: 100, currency: 'USD' }
  ])
    assert.throws(() => get({ cashflows: [f] }));
});

test('offline CLI example prints the actual computed result and labels it synthetic', () => {
  const cli = new URL('../src/finance/planning/account-returns-cli.mts', import.meta.url);
  const run = spawnSync(process.execPath, [cli.pathname, '--example'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(
    JSON.parse(run.stdout),
    JSON.parse(JSON.stringify({ mode: 'synthetic', ...get({}) }))
  );
});

test('a full loss has period TWR -100% and no finite XIRR root; impossible balance is not presented as a valid TWR', () => {
  const loss = get({ cashflows: [], marks: [], closing: { date: '2026-01-01', valueCents: 0 } });
  assert.equal(loss.twr.rate, -1);
  assert.equal(loss.xirr.status, 'no-root');
  const impossible = get({
    cashflows: [{ date: '2025-07-01', direction: 'withdrawal', cents: 12000 }]
  });
  assert.equal(impossible.twr.status, 'negative-balance');
  assert.equal(impossible.twr.rate, null);
});

test('initial deposit after opening starts TWR at funding, not at zero or at account opening', () => {
  const first = '2025-07-01';
  const data = {
    opening: { date: '2025-01-01', valueCents: 0 },
    closing: { date: '2026-07-01', valueCents: 11000 },
    cashflows: [{ date: first, direction: 'deposit', cents: 10000 }],
    marks: [{ date: first, valueCents: 0 }]
  };
  const r = get(data);
  const funded = get({
    ...data,
    opening: { date: first, valueCents: 10000 },
    cashflows: [],
    marks: []
  });
  assert.equal(r.twr.status, 'computed');
  assert.deepEqual(r.twr, funded.twr);
  assert.equal(r.twr.segments.length, 1);
  assert.equal(r.twr.segments[0].from, first);
  near(r.twr.rate, 0.1);
  near(r.xirr.annualRate, 0.1);

  assert.equal(get({ ...data, marks: [] }).twr.status, 'missing-boundary-valuation');
  assert.equal(get({ ...data, marks: [{ date: first, valueCents: 1 }] }).twr.status, 'zero-base');
  const onlyDeposit = get({ ...data, closing: { date: first, valueCents: 10000 } });
  assert.equal(onlyDeposit.twr.status, 'zero-base');
  assert.equal(onlyDeposit.twr.rate, null);
});

test('an empty interval after full redemption is not reclassified as initial funding', () => {
  const out = '2025-04-01';
  const back = '2025-07-01';
  const r = get({
    cashflows: [
      { date: out, direction: 'withdrawal', cents: 10000 },
      { date: back, direction: 'deposit', cents: 10000 }
    ],
    marks: [
      { date: out, valueCents: 10000 },
      { date: back, valueCents: 0 }
    ]
  });
  assert.equal(r.twr.status, 'zero-base');
  assert.equal(r.twr.rate, null);
  assert.equal(r.twr.at, out);
  assert.equal(r.twr.segments.length, 1);
});
