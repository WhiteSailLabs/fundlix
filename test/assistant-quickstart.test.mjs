import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
// The release request may refer to an unpublished candidate. Pin the tested public checkout.
const tag = 'v1.7.0';
const commit = '343e9fd51343e1dbc8b871d9a3d455186145cd06';
const engines = JSON.parse(read('package.json')).engines.node;
const project = 'https://github.com/hpoenixf/fundlix/';
const demo = 'npm run agent -- --case document-compare';
const sec = 'node src/sec-edgar-cli.mjs --issuer AAPL --period-end 2025-09-27';

for (const locale of ['', '.zh-CN']) {
  const path = 'docs/getting-started-with-an-assistant' + locale + '.md';
  test(
    path + ' checks out the approved tag before the offline and optional public examples',
    () => {
      const guide = read(path);
      assert.ok(guide.includes(project + 'releases/tag/' + tag));
      const checkout = guide.indexOf('git checkout --detach ' + tag + '\ngit rev-parse HEAD\n');
      const verify = guide.indexOf(commit);
      const install = guide.indexOf('npm ci --ignore-scripts --no-audit --no-fund');
      assert.ok(
        checkout >= 0 && checkout < verify && verify < install && install < guide.indexOf(demo)
      );
      assert.ok(guide.includes(project + 'blob/' + tag + '/docs/local-gui-live.md'));
      assert.ok(guide.includes(engines));
      const prompt = guide
        .split('\n')
        .filter((line) => line.startsWith('>'))
        .join('\n');
      assert.ok(prompt.includes(tag) && prompt.includes('document-compare'));
      for (const [version] of guide.matchAll(/\bv\d+\.\d+\.\d+\b/g)) assert.equal(version, tag);
      const offline = guide.indexOf(demo);
      const contact = guide.indexOf('FUNDLIX_SEC_USER_AGENT');
      assert.ok(offline > 0 && offline < contact && contact < guide.indexOf(sec));
      for (const marker of [
        'report.md',
        'content-index.json',
        'recordPath',
        'filing.url',
        'SEC_USER_AGENT_REQUIRED',
        'sec-edgar-quickstart.md',
        'examples/sec-ivv-evidence/README.md'
      ]) {
        assert.ok(guide.includes(marker), marker);
      }
    }
  );
}
