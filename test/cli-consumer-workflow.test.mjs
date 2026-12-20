import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const yaml = readFileSync(new URL('../.github/workflows/publish-cli.yml', import.meta.url), 'utf8');
const consumer = yaml.split('\n  consumer:\n')[1];
const script = consumer.split('        run: |\n')[1].replace(/^          /gm, '');
const version = '1.7.3';
const digest = (algorithm, format) => createHash(algorithm).update('fixture').digest(format);

function check(t, mode) {
  const dir = mkdtempSync(join(tmpdir(), 'consumer-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const executable = (name, body) =>
    writeFileSync(join(dir, name), '#!/bin/bash\nset -eu\n' + body, { mode: 0o755 });
  const sri = 'sha512-' + digest('sha512', 'base64');
  writeFileSync(
    join(dir, 'metadata'),
    JSON.stringify({
      'dist-tags': { latest: version },
      versions: { [version]: { dist: { integrity: mode === 'bad-record' ? 'bad' : sri } } }
    })
  );
  writeFileSync(join(dir, 'trace'), '');
  writeFileSync(join(dir, 'summary'), '');
  executable('sleep', 'true');
  executable(
    'curl',
    `case "$*" in
  *'https://registry.npmjs.org/@fundlix%2fcli') cat "$RUNNER_TEMP/metadata" ;;
  *"https://registry.npmjs.org/@fundlix/cli/-/cli-$VERSION.tgz -o public.tgz") printf fixture > public.tgz ;;
  *) exit 20 ;;
esac`
  );
  executable(
    'npm',
    `test "$1" = install && test "$2" = '@fundlix/cli@latest' || exit 21
for flag in --ignore-scripts --registry=https://registry.npmjs.org/ "--prefix $PWD" "--cache $PWD/cache"; do
  [[ " $* " == *" $flag "* ]] || exit 22
done
[[ "$PWD" == "$RUNNER_TEMP"/consumer.* && ! -e cache && ! -e node_modules ]] || exit 23
mkdir -p cache node_modules/@fundlix/cli node_modules/.bin
v=$VERSION
if [[ $MODE == stale || ( $MODE == lag && ! -s "$RUNNER_TEMP/trace" ) ]]; then v=1.7.2; fi
echo "install $v" >> "$RUNNER_TEMP/trace"
sri=$SRI
if [[ $MODE == bad-lock ]]; then sri=bad; fi
printf '{"version":"%s"}' "$v" > node_modules/@fundlix/cli/package.json
printf '{"packages":{"node_modules/@fundlix/cli":{"version":"%s","integrity":"%s"}}}' "$v" "$sri" > package-lock.json
cat >node_modules/.bin/fundlix <<'BIN'
#!/bin/bash
echo "$1" >> "$RUNNER_TEMP/trace"
if [[ $1 == --version ]]; then
  if [[ $MODE == bad-bin ]]; then echo 1.7.2; else echo "$VERSION"; fi
fi
BIN
chmod +x node_modules/.bin/fundlix`
  );
  const result = spawnSync('bash', ['-c', script], {
    cwd: dir,
    timeout: 10000,
    encoding: 'utf8',
    env: {
      PATH: dir + ':' + process.env.PATH,
      HOME: dir,
      RUNNER_TEMP: dir,
      GITHUB_STEP_SUMMARY: join(dir, 'summary'),
      VERSION: version,
      SHA256: mode === 'bad-bytes' ? '0'.repeat(64) : digest('sha256', 'hex'),
      CHANNEL: 'latest',
      SRI: sri,
      MODE: mode
    }
  });
  assert.ifError(result.error);
  return {
    ...result,
    trace: readFileSync(join(dir, 'trace'), 'utf8').trim().split('\n').filter(Boolean),
    summary: readFileSync(join(dir, 'summary'), 'utf8')
  };
}

test('anonymous consumer retries a stale channel in a fresh prefix before executing verified bytes', (t) => {
  assert.match(consumer, /permissions: \{\}/);
  assert.doesNotMatch(consumer, /npm publish|id-token:|secrets\.|checkout@|NODE_AUTH_TOKEN/);
  const result = check(t, 'lag');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.trace, ['install 1.7.2', 'install 1.7.3', '--version', 'doctor']);
  assert.match(result.summary, /@fundlix\/cli@1\.7\.3 sha512-/);
});

test('stale channel is bounded and never falls back to an exact-version install', (t) => {
  const result = check(t, 'stale');
  assert.equal(result.status, 1);
  assert.deepEqual(result.trace, Array(6).fill('install 1.7.2'));
  assert.equal(result.summary, '');
});

test('registry, installed integrity and executable mismatches fail without a success receipt', (t) => {
  for (const [mode, trace] of [
    ['bad-bytes', []],
    ['bad-record', []],
    ['bad-lock', ['install 1.7.3']],
    ['bad-bin', ['install 1.7.3', '--version']]
  ]) {
    const result = check(t, mode);
    assert.notEqual(result.status, 0, mode);
    assert.deepEqual(result.trace, trace, mode);
    assert.equal(result.summary, '');
  }
});
