import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ownerDataAuthority,
  ownerDataExtensions,
  ownerDirectRead,
  ownerCatalog
} from '../src/data/owner-readonly.mjs';
import { SOURCES_PROFILE, slots, validateRead, catalog } from '../src/data/owner-sources.mjs';
const scope = {
  profile: SOURCES_PROFILE,
  projectId: '11111111-1111-4111-8111-111111111111',
  configSha256: 'a'.repeat(64),
  runId: 'run_sources'
};
const keys = Object.fromEntries(slots.map((s) => [s, 'private-' + s]));
const on = '2025-01-03';
const id = { callId: 'call_observation' };
test('catalog uses exact Web grants, excludes half a key pair, and cannot widen a frozen SOFR grant', () => {
  const old = ownerDataAuthority({ ...scope, profile: 'fundlix-public-sofr@1' });
  assert.throws(() => ownerDataExtensions(old, scope), /OWNER_DATA_SCOPE/);
  assert.throws(() => ownerDirectRead(old, scope, {}), /OWNER_DATA_SCOPE/);
  const auth = ownerDataAuthority({ ...scope, keys: { 'alpaca-id': 'id' } });
  assert.equal(ownerCatalog(auth, scope.projectId, scope.configSha256).length, 4);
  assert.throws(
    () => ownerDataExtensions(auth, { ...scope, configSha256: 'b'.repeat(64) }),
    /MISMATCH/
  );
  const [search, describe] = ownerDataExtensions(ownerDataAuthority({ ...scope, keys }), scope);
  assert.equal(search.execute({ text: '' }).items.length, 13);
  assert.equal(search.execute({ text: '同花顺' }).items.length, 3);
  assert.equal(describe.execute({ handle: 'alpaca-close' }).delivery, 'owner-only');
  assert.doesNotMatch(JSON.stringify(search.execute({ text: '' })), /private-/);
});
test('one Run may read multiple observations, with exact-day missingness, no duplicate or secret output', async () => {
  let n = 0;
  const auth = ownerDataAuthority({
    ...scope,
    keys,
    fetchImpl: async (url) => {
      n++;
      if (String(url).startsWith('https://api.stlouisfed.org/')) {
        assert.equal(new URL(url).searchParams.get('api_key'), keys.fred);
        return Response.json({
          count: 1,
          observations: [{ date: on, value: '4.5', realtime_start: on, realtime_end: on }]
        });
      }
      return Response.json({ refRates: [] });
    }
  });
  const query = ownerDataExtensions(auth, scope)[2];
  const fred = await query.execute({ handle: 'fred-dgs10', on }, id);
  assert.equal(fred.value, '4.5');
  assert.doesNotMatch(JSON.stringify(fred), /private-|api_key/);
  const sofr = await query.execute({ handle: 'nyfed-sofr', on }, { callId: 'call_other' });
  assert.equal(sofr.status, 'missing');
  assert.equal(sofr.value, null);
  await assert.rejects(
    ownerDataExtensions(auth, scope)[2].execute({ on, handle: 'fred-dgs10' }, id),
    /BUDGET/
  );
  assert.equal(n, 2);
});
test('private feed delivered only through direct view, including IEX isolation and restricted symbol list', async () => {
  let n = 0;
  const auth = ownerDataAuthority({
    ...scope,
    keys,
    fetchImpl: async (url, init) => {
      n++;
      assert.equal(new URL(url).hostname, 'data.alpaca.markets');
      assert.equal(new URL(url).searchParams.get('feed'), 'iex');
      assert.equal(init.method, 'GET');
      assert.equal(new Headers(init.headers).get('APCA-API-SECRET-KEY'), keys['alpaca-secret']);
      return Response.json({ symbol: 'IVV', bars: [{ t: on + 'T05:00:00Z', c: 123.4 }] });
    }
  });
  const args = { handle: 'alpaca-close', symbol: 'IVV', on };
  const query = ownerDataExtensions(auth, scope)[2];
  assert.equal((await query.execute(args, id)).status, 'owner-view-required');
  assert.equal(n, 0);
  const result = await ownerDirectRead(auth, scope, args);
  assert.equal(result.value, '123.4');
  assert.doesNotMatch(JSON.stringify(result), /private-/);
  assert.equal(n, 1);
  for (const bad of [
    { symbol: 'ABC' },
    { url: 'https://example.invalid' },
    { on: '2025-02-29' },
    { apiKey: 'secret' },
    { order: 'buy' }
  ])
    await assert.rejects(ownerDirectRead(auth, scope, { ...args, ...bad }), /INVALID_QUERY/);
  assert.equal(n, 1);
});
test('provider-specific dates, identities and fields never reach a different adapter', () => {
  const rows = catalog(keys);
  const check = (handle, extra) => validateRead({ on, handle, ...extra }, rows);
  for (const handle of ['wind-close', 'hithink-close']) {
    check(handle, { symbol: '510300.SH', from: '2024-12-04' });
    assert.throws(
      () => check(handle, { symbol: '510300.SH', from: '2024-12-03' }),
      /INVALID_QUERY/
    );
  }
  check('hithink-nav', { symbol: '110020.OF', shareClass: 'A' });
  check('hithink-holdings', {
    symbol: '110020.OF',
    periodEnd: '2024-09-30',
    asset: 'stock',
    reportType: 'quarterly'
  });
  assert.throws(() => check('hithink-nav', { symbol: '110020.OF' }), /INVALID_QUERY/);
  assert.throws(() => check('fred-dgs10', { vintage: '2024-01-01' }), /INVALID_QUERY/);
  assert.throws(() => check('sec-aapl', { symbol: 'MSFT' }), /INVALID_QUERY/);
});
