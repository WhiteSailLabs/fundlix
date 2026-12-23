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
assert.equal(metadata.expired, false);
assert.equal(metadata.workflow_run.head_repository_id, 1434437757);
const run = JSON.parse(api('runs/' + metadata.workflow_run.id));
assert.equal(run.head_repository.id, 1434437757);
assert.equal(run.repository.id, 1434437757);
assert.equal(run.conclusion, 'success');
if (Object.hasOwn(candidate, 'publicationRun')) {
  const { publicationRun, merge } = candidate;
  assert(Number.isSafeInteger(publicationRun) && publicationRun > 0);
  assert.match(merge, /^[0-9a-f]{40}$/);
  assert.equal(metadata.name, 'cli-delta-preview');
  assert.equal(run.event, 'workflow_run');
  assert.equal(run.path, '.github/workflows/cli-release-delta.yml');
  assert.equal(run.run_attempt, 1);
  assert.equal(run.head_branch, 'main');
  assert.equal(run.head_sha, metadata.workflow_run.head_sha);
  assert.equal(run.display_title, 'CLI comparison ' + publicationRun + ' ' + merge);
  const read = path => JSON.parse(exec('gh', 'api', 'repos/hpoenixf/fundlix/' + path));
  const publication = read('actions/runs/' + publicationRun);
  assert.equal(publication.path, '.github/workflows/release.yml');
  assert.equal(publication.head_sha, merge);
  assert.equal(publication.head_branch, 'release/' + version);
  assert.equal(publication.head_repository.id, 1434437757);
  assert.equal(publication.event, 'push');
  assert.equal(publication.conclusion, 'success');
  assert.equal(read('commits/' + merge).parents[0].sha, source);
  assert.equal(read('git/ref/tags/v' + version).object.sha, merge);
  for (const [path, pin] of [
    ['.github/workflows/cli-release-delta.yml', 'e8200f3ece52e6d5bb2ccde2704b157d5abdd2f2d0c17c591371fe33c3133b28'],
    ['.github/cli-delta.py', 'e0a90db1f8bbee760ccae83a5a8846ef67958f061face6ca0b443b144c5ad90f']
  ]) {
    const bytes = Buffer.from(read('contents/' + path + '?ref=' + run.head_sha).content, 'base64');
    assert.equal(createHash('sha256').update(bytes).digest('hex'), pin);
  }
} else {
  assert.equal(metadata.name, 'fundlix-cli-preview');
  assert.equal(metadata.workflow_run.head_sha, source);
  assert.equal(run.path, '.github/workflows/cli-package.yml');
  assert.equal(run.head_sha, source);
  assert(['pull_request', 'workflow_dispatch'].includes(run.event));
}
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
