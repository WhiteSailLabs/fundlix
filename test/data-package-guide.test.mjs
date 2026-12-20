import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('standalone install, API reference and both host instructions match the locked SDK', () => {
  const guide = readFileSync('docs/fund-data.md', 'utf8');
  const pkg = JSON.parse(readFileSync('package-lock.json')).packages['node_modules/@fundlix/data'];
  assert.ok(guide.includes('npm install --save-exact @fundlix/data@' + pkg.version + ' '));
  assert.ok(guide.includes('/blob/v' + pkg.version + '/API.md'));
  assert.ok(guide.includes('/releases/tag/v' + pkg.version));
  assert.equal(
    guide.match(new RegExp('@fundlix/data ' + pkg.version.replaceAll('.', '\\.'), 'g'))?.length,
    2
  );
  assert.ok(guide.includes('node scripts/acceptance/data-package.mjs'));
  assert.ok(guide.indexOf('npm run data\n') < guide.indexOf('npm ci --omit=optional'));
});
