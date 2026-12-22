import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

test('Data can validate a Wind observation without importing a Workspace, key holder or vendor transport', async () => {
  const hooks = registerHooks({
    load(url, context, next) {
      if (
        url.includes('/src/gui-host/') ||
        /\/src\/adapters\/wind\/(?:owner-host\.mts|wind-fund\.mjs)(?:\?|$)/u.test(url)
      )
        throw Error('Unexpected credential, transport or Workspace module: ' + url);
      return next(url, context);
    }
  });
  try {
    for (const guarded of [
      '../src/gui-host/owner-wind.mts',
      '../src/adapters/wind/owner-host.mts',
      '../src/adapters/wind/wind-fund.mjs'
    ])
      await assert.rejects(import(guarded + '?guard-probe'), /Unexpected credential/);
    await import('../src/data/owner-sources.mjs');
    const { windProvider } = await import('../src/data/wind.mjs');
    const q = { windCode: '510300.SH', beginDate: '2026-06-01', endDate: '2026-06-02' };
    let observed = 0;
    const one = windProvider(q, {
      async execute(args) {
        observed++;
        assert.deepEqual(args, q);
        return { schemaVersion: 'unexpected-result' };
      }
    });
    assert.equal(observed, 0);
    await assert.rejects(one.query('market.close.daily', { on: q.endDate }), {
      code: 'GUI_WIND_RESULT_CHANGED'
    });
    assert.equal(observed, 1);
    assert.throws(() => windProvider({ ...q, extra: 'unexpected' }, {}), {
      code: 'GUI_WIND_INVALID_QUERY'
    });
  } finally {
    hooks.deregister();
  }
});
