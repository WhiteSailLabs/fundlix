import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';

// A new process for each package shape keeps the real installed SDK and the
// other tests' module caches untouched. No model, vendor request or credentials.
const sessionProbe = `
  import { registerHooks } from 'node:module';
  const [mode, file] = process.argv.slice(1);
  let attempts = 0;
  registerHooks({resolve(name, context, next) {
    if (name !== '@fundlix/data') return next(name, context);
    attempts++;
    if (mode === 'unavailable') throw Error('synthetic package absent');
    if (mode === 'real') return next(name, context);
    const code = mode === 'not-callable' ? 'export const readFund = 1' : 'export const unrelated = 1';
    return {url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true};
  }});
  const { openDataSession } = await import('./src/data/session.mjs');
  const session = await openDataSession(file);
  try {
    const invoke = (name, args) => {
      const tool = session.extensions.find(t => t.name === name);
      tool.validate(args);
      return tool.execute(args, {callId:'synthetic'});
    };
    const listing = await invoke('search_data', {text:''});
    const local = listing.items.find(i => i.connection === 'local');
    const read = await invoke('query_data', {handle:local.handle, on:'2028-02-29'});
    console.log(JSON.stringify({attempts, connections:listing.items.map(i=>i.connection).sort(), unavailable:listing.unavailable ?? [], localValue:read.rows[0].value}));
  } finally { await session.close(); }`;
test('only the incompatible optional SDK loses its handle; the independently enabled local source stays usable', async (t) => {
  const output = resolve('test-output');
  await mkdir(output, { recursive: true });
  const dir = await mkdtemp(join(output, 'data-sdk-contract-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = join(dir, 'config.json');
  await copyFile('fixtures/fund-observations.v1.json', join(dir, 'official.json'));
  await copyFile('packages/data-bridge/example.json', join(dir, 'local.json'));
  for (const [mode, enabled, reason] of [
    ['real', true, null],
    ['missing-export', true, 'OFFICIAL_SDK_INCOMPATIBLE'],
    ['not-callable', true, 'OFFICIAL_SDK_INCOMPATIBLE'],
    ['unavailable', true, 'OFFICIAL_SDK_UNAVAILABLE'],
    ['disabled', false, null]
  ]) {
    await writeFile(
      config,
      JSON.stringify({
        allowModel: true,
        connections: {
          official: { type: 'official', file: 'official.json', enabled },
          local: { type: 'local', file: 'local.json', enabled: true }
        }
      })
    );
    const child = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', sessionProbe, mode, config],
      { encoding: 'utf8', env: {}, timeout: 12000 }
    );
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), {
      attempts: enabled ? 1 : 0,
      connections: mode === 'real' ? ['local', 'official'] : ['local'],
      unavailable: reason ? [{ connection: 'official', reason }] : [],
      localValue: '1.2345'
    });
  }
});
