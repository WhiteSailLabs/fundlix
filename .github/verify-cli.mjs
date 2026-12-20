import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

const candidate = JSON.parse(readFileSync(new URL('./cli-candidate.json', import.meta.url)));
const { version, source, artifact, sha256 } = candidate;
const { GITHUB_REF_TYPE, GITHUB_REF_NAME, RUNNER_TEMP, GITHUB_OUTPUT } = process.env;
const numeric = '(?:0|[1-9][0-9]*)';
const identifier = '(?:' + numeric + '|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)';
assert.match(
  version,
  new RegExp(
    '^' + numeric + '(?:\\.' + numeric + '){2}(?:-' + identifier + '(?:\\.' + identifier + ')*)?$'
  )
);
assert(version.length <= 256 && !/\s/.test(version));
assert.match(source, /^[a-f0-9]{40}$/);
assert.match(sha256, /^[a-f0-9]{64}$/);
assert(Number.isSafeInteger(artifact) && artifact > 0);
if (GITHUB_REF_TYPE === 'tag') assert.equal(GITHUB_REF_NAME, 'npm-cli-v' + version);
const channel = version.includes('-') ? 'next' : 'latest';

const exec = (bin, ...args) => execFileSync(bin, args, { maxBuffer: 20 * 1024 * 1024 });
const api = (path) => exec('gh', 'api', 'repos/hpoenixf/fundlix/actions/' + path);
const metadata = JSON.parse(api('artifacts/' + artifact));
assert.equal(metadata.name, 'fundlix-cli-preview');
assert.equal(metadata.expired, false);
assert.equal(metadata.workflow_run.head_repository_id, 1434437757);
assert.equal(metadata.workflow_run.head_sha, source);
const run = JSON.parse(api('runs/' + metadata.workflow_run.id));
assert.equal(run.path, '.github/workflows/cli-package.yml');
assert.equal(run.head_sha, source);
assert.equal(run.head_repository.id, 1434437757);
assert.equal(run.conclusion, 'success');
assert(['pull_request', 'workflow_dispatch'].includes(run.event));
const zip = join(RUNNER_TEMP, 'candidate.zip');
const file = join(RUNNER_TEMP, 'package.tgz');
const bytes = api('artifacts/' + artifact + '/zip');
const digest = (data) => createHash('sha256').update(data).digest('hex');
assert.equal('sha256:' + digest(bytes), metadata.digest);
writeFileSync(zip, bytes, { flag: 'wx' });
assert.equal(exec('unzip', '-Z1', zip).toString().trim(), 'fundlix-cli-' + version + '.tgz');
const tgz = exec('unzip', '-p', zip);
assert.equal(digest(tgz), sha256);
writeFileSync(file, tgz, { flag: 'wx' });
const pkg = JSON.parse(exec('tar', '-xOzf', file, 'package/package.json'));
assert.equal(pkg.name, '@fundlix/cli');
assert.equal(pkg.version, version);
assert.equal(pkg.repository.url, 'git+https://github.com/hpoenixf/fundlix.git');
assert.deepEqual(pkg.publishConfig, { access: 'public', tag: channel });
assert(!pkg.scripts && !pkg.private);
const registry = await fetch('https://registry.npmjs.org/@fundlix%2fcli');
assert.equal(registry.status, 200);
const record = await registry.json();
assert.equal(record.name, pkg.name);
assert(
  !Object.hasOwn(record.versions, version),
  'This version already exists. Inspect it before proceeding.'
);
if (channel === 'latest') {
  const latest = record['dist-tags'].latest;
  const order = version.localeCompare(latest.split('-')[0], 'en', { numeric: true });
  assert(order > 0 || (order === 0 && latest.includes('-')), 'Refusing to move latest backwards');
}
console.log({ version, source, artifact, sha256, channel, run: run.html_url });
appendFileSync(
  GITHUB_OUTPUT,
  'version=' + version + '\nchannel=' + channel + '\nsha256=' + sha256 + '\n'
);
