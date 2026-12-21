import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';

test('new data modules are strictly typed; the legacy inventory may only shrink', async () => {
  const legacy = new Set([
    'connectors.mjs',
    'discovery.mjs',
    'official.mjs',
    'owner-readonly.mjs',
    'owner-sources.mjs',
    'public-sofr-profile.mjs',
    'report.mjs',
    'research.mjs',
    'session.mjs',
    'wind.mjs'
  ]);
  const root = new URL('../src/data/', import.meta.url);
  for (const filename of await readdir(root, { recursive: true })) {
    if (!/\.(?:c|m)?(?:ts|js)$/.test(filename)) continue;
    const source = await readFile(new URL(filename, root), 'utf8');
    if (legacy.has(filename)) continue;
    assert.ok(!/@ts-nocheck\b/.test(source), filename);
    assert.ok(
      filename.endsWith('.mts') || (filename.endsWith('.mjs') && /^\/\/ @ts-check\b/m.test(source)),
      `Use .mts or checked .mjs for ${filename}`
    );
  }
});
