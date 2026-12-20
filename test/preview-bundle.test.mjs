import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const image = 'ghcr.io/hpoenixf/fundlix-workspace@sha256:' + 'a'.repeat(64);
const tag = 'v1.6.0';
const builder = resolve('scripts/compose/preview-bundle.mjs');
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'preview kit '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  const inputs = [
    'compose.yaml',
    'compose.preview.yaml',
    'scripts/compose/init-postgres.sh',
    'scripts/deploy/postgres-runtime.sql'
  ];
  for (const path of ['.github', 'scripts/compose', 'scripts/deploy'])
    mkdirSync(join(root, path), { recursive: true });
  for (const file of inputs) writeFileSync(join(root, file), 'tagged ' + file);
  writeFileSync(join(root, 'package.json'), '{"version":"1.6.0"}');
  writeFileSync(join(root, '.github/release.json'), '{"version":"1.6.0","publish":true}');
  git('add', '--', ...inputs, 'package.json', '.github/release.json');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'test'
  );
  git('tag', tag);
  writeFileSync(join(root, 'compose.yaml'), 'uncommitted');
  const rev = git('rev-parse', 'HEAD');
  const kit = join(root, 'kit');
  const build = (ref = image, sha = rev) =>
    spawnSync(process.execPath, [builder, tag, sha, ref, kit], { cwd: root, encoding: 'utf8' });
  const calls = join(root, 'calls');
  writeFileSync(
    join(root, 'docker'),
    `#!/bin/sh
echo "$*" >> "$CALLS"
case "$*" in
  'context inspect'*) echo unix:///var/run/docker.sock ;;
  'version '*) echo 29.0.0 ;;
  *' pull '*) [ "$FAIL" != pull ] ;;
  'image inspect '*Architecture*) echo "linux/amd64 node https://github.com/hpoenixf/fundlix 1.6.0 $REV" ;;
  'image inspect '*|'inspect '*) echo sha256:abc ;;
  *' ps -q workspace') echo fixture ;;
esac
`,
    { mode: 0o755 }
  );
  const start = (env = {}) =>
    spawnSync('sh', [join(kit, 'preview.sh')], {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: root + ':/usr/bin:/bin',
        CALLS: calls,
        REV: rev,
        FUNDLIX_PREVIEW_IMAGE: 'bad:latest',
        ...env
      }
    });
  return { kit, build, start, calls };
}

test('only a digest, matching tag and fresh destination produce a kit from committed inputs', (t) => {
  const { kit, build } = fixture(t);
  for (const value of ['bad:latest', image + '\nBAD=1', image.replace('hpoenixf', 'elsewhere')])
    assert.notEqual(build(value).status, 0);
  assert.notEqual(build(image, '0'.repeat(40)).status, 0);
  assert.equal(existsSync(kit), false);
  const result = build();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(kit, 'compose.yaml'), 'utf8'), 'tagged compose.yaml');
  assert.notEqual(build().status, 0);
});
test('missing mounts and altered inputs stop before Docker', (t) => {
  const { kit, build, start, calls } = fixture(t);
  assert.equal(build().status, 0);
  const file = join(kit, 'scripts/deploy/postgres-runtime.sql');
  writeFileSync(file, 'tampered');
  assert.notEqual(start().status, 0);
  rmSync(file);
  assert.notEqual(start().status, 0);
  assert.ok(!existsSync(calls));
});
test('pull failures and mismatched source do not reach Compose, success uses no build', (t) => {
  const { build, start, calls } = fixture(t);
  assert.equal(build().status, 0);
  assert.notEqual(start({ FAIL: 'pull' }).status, 0);
  assert.notEqual(start({ REV: 'other' }).status, 0);
  assert.doesNotMatch(readFileSync(calls, 'utf8'), /compose /);
  const result = start();
  assert.equal(result.status, 0, result.stderr);
  const log = readFileSync(calls, 'utf8');
  assert.ok(log.includes('pull --platform linux/amd64 ' + image));
  assert.ok(log.includes('up --no-build --wait'));
  assert.doesNotMatch(log, /bad:latest/);
});
