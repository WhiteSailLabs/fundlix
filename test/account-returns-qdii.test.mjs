import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { interval, readMark } from '../examples/account-returns-qdii/replay.mjs';
const s = JSON.parse(
  readFileSync(
    new URL('../examples/account-returns-qdii/observations.v1.json', import.meta.url),
    'utf8'
  )
);
test('USD fund valuation report is not available before disclosure; CNY share is not reconverted', () => {
  assert.equal(interval(s.opening, s.early).returns, null);
  assert.equal(readMark(s.early).reason, 'nav-not-available');
  const r = interval(s.opening, s.closing),
    c = interval(s.cnyOpen, s.cnyClose);
  assert.equal(r.opening.valueCents, 70000);
  assert.equal(r.closing.valueCents, 78100);
  assert.equal(r.closing.valuationDate, '2025-12-31');
  assert.equal(r.closing.navPublishedOn, '2026-01-06');
  assert.equal(r.closing.fxDate, '2025-12-31');
  assert.equal(c.closing.fxDate, null);
  assert.deepEqual(c.returns, r.returns);
  assert.ok(Math.abs(r.returns.twrPeriod - 81 / 700) < 1e-12);
  assert.ok(Math.abs(r.returns.xirrAnnual - 81 / 700) < 1e-12);
  assert.equal(interval(s.opening, s.cnyClose).returns, null);
});
test('never use a reference midpoint, inverse pair, stale date, wrong fixing, or already-adjusted NAV', () => {
  assert.equal(interval(s.opening, s.refOnly).returns, null);
  for (const [key, value] of [
    ['pair', 'CNY/USD'],
    ['usage', 'reference'],
    ['baseUnits', 0],
    ['fixing', '09:15'],
    ['timeZone', 'UTC'],
    ['rateType', 'central-parity'],
    ['value', 0],
    ['disclosedOn', '2026-01-07']
  ]) {
    const m = structuredClone(s.closing);
    m.fx.row[key] = value;
    assert.equal(readMark(m).valueCents, null, key);
  }
  const m = structuredClone(s.closing);
  m.fxRule.rateDate = '2025-12-30';
  assert.equal(readMark(m).valueCents, null);
  const prev = structuredClone(m);
  prev.fx.day = prev.fx.row.observedOn = prev.fx.row.effectiveOn = '2025-12-30';
  assert.equal(readMark(prev).fxDate, '2025-12-30');
  const a = structuredClone(s.closing);
  a.nav.row.metric = 'provider-adjusted';
  assert.equal(readMark(a).valueCents, null);
  const b = structuredClone(s.closing);
  b.nav.row.fund.shareClass = 'other';
  assert.equal(readMark(b).valueCents, null);
  assert.equal(readMark({ ...s.cnyClose, fx: s.closing.fx }).reason, 'already-cny-do-not-convert');
});

test('a separately disclosed two-for-one split doubles shares, not total return; missing or reverse direction stays unknown', () => {
  const result = interval(s.splitOpen, s.splitClose);
  assert.equal(result.opening.shares, '100');
  assert.equal(result.closing.shares, '200');
  assert.deepEqual(result.returns, interval(s.opening, s.closing).returns);
  assert.equal(result.closing.splitSource, 'synthetic:split-register');
  const x = structuredClone(s.splitClose);
  x.terminalSplit.row.direction = 'old-per-new';
  assert.equal(interval(s.splitOpen, x).returns, null);
  const y = structuredClone(s.splitClose);
  y.terminalSplit.status = 'missing';
  assert.equal(interval(s.splitOpen, y).returns, null);
  const z = structuredClone(s.splitClose);
  z.nav.row.metric = 'provider-adjusted';
  assert.equal(interval(s.splitOpen, z).returns, null);
});
