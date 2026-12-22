import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { accountSearchCredentials } from '../src/account/search-credentials.mts';
test('hosted search selects only bound provider credentials in the same environment', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'account-search-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const write = (name, value) =>
    writeFile(join(dir, 'fundlix-search-' + name + '.key'), value, { mode: 0o600 });
  await write('deepseek-stage', 'fixture-a');
  await write('yuanbao-production', 'fixture-b');
  const load = (config) => accountSearchCredentials(dir, 'stage', config);
  assert.deepEqual(await load({ search: 'exa-public-preview' }), {});
  assert.deepEqual(await load({ search: 'deepseek-search' }), {
    WEB_RESEARCH_DEEPSEEK_API_KEY: 'fixture-a'
  });
  await assert.rejects(load({ search: 'yuanbao-search' }), { code: 'ACCOUNT_SEARCH_CREDENTIAL' });
  await write('yuanbao-stage', 'fixture-c');
  assert.deepEqual(
    await load({ search: 'exa-public-preview', searchAlternates: ['yuanbao-mcp'] }),
    { WEB_RESEARCH_YUANBAO_API_KEY: 'fixture-c' }
  );
  await write('yuanbao-stage', 'invalid\nkey');
  await assert.rejects(load({ search: 'yuanbao-search' }), { code: 'ACCOUNT_SEARCH_CREDENTIAL' });
});
