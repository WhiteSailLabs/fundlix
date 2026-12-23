import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { postgresAssets, postgresPlan } from '../scripts/postgres-assets.mjs';

const dir = new URL('../scripts/deploy/', import.meta.url);
const cli = new URL('../scripts/postgres-assets.mjs', import.meta.url);
const output = (plans) => plans.map((asset) => asset.output);

test('every deployment SQL source is packaged exactly once, including rendered memory SQL', async () => {
  const actual = (await readdir(dir)).filter(
    (file) => /^postgres-.*\.sql$/.test(file) || /^postgres-.*\.mjs$/.test(file)
  );
  assert.deepEqual(postgresAssets.map((asset) => asset.source).sort(), actual.sort());
  assert.equal(new Set(output(postgresAssets)).size, postgresAssets.length);
  assert.deepEqual(
    postgresAssets
      .filter((asset) => asset.source !== asset.output)
      .map(({ source, output }) => [source, output]),
    [['postgres-owner-memory.mjs', 'postgres-owner-memory.sql']]
  );
});

test('profile subsets preserve dependencies and do not turn Compose preview into a full installation', async () => {
  for (const plan of [
    postgresAssets,
    ...['preview', 'runtime-qualification', 'account-memory-qualification'].map(postgresPlan)
  ]) {
    const installed = new Set();
    for (const { id, requires } of plan) {
      for (const dep of requires) assert.ok(installed.has(dep), id + ' requires earlier ' + dep);
      assert.ok(!installed.has(id));
      installed.add(id);
    }
  }
  const init = await readFile(
    new URL('../scripts/compose/init-postgres.sh', import.meta.url),
    'utf8'
  );
  const composeFiles = [...init.matchAll(/-f \/opt\/tryout\/(postgres-[\w-]+\.sql)/g)].map(
    (x) => x[1]
  );
  assert.deepEqual(composeFiles, output(postgresPlan('preview')));
  assert.deepEqual(composeFiles, ['postgres-runtime.sql']);
  assert.ok(postgresPlan('runtime-qualification').some((x) => x.id === 'daily-scheduled-grant'));
  assert.ok(!postgresPlan('runtime-qualification').some((x) => x.id === 'owner-memory'));
  assert.equal(postgresPlan('account-memory-qualification').at(-1).id, 'owner-memory');
});

test('shell selectors print only ordered filenames and reject an unknown profile before printing', () => {
  const run = (...args) =>
    spawnSync(process.execPath, [fileURLToPath(cli), ...args], { encoding: 'utf8' });
  const good = run('runtime-qualification', '--addons');
  assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(
    good.stdout.trim().split('\n'),
    output(postgresPlan('runtime-qualification')).slice(1)
  );
  for (const args of [['typo'], ['preview', '--unknown'], ['preview', '--addons', 'extra']]) {
    const bad = run(...args);
    assert.notEqual(bad.status, 0);
    assert.equal(bad.stdout, '');
  }
});
