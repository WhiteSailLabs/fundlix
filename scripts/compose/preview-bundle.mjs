// Build the reader kit from an exact tagged source, independent of the current checkout.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const [tag, revision, image, out] = process.argv.slice(2);
assert.equal(process.argv.length, 6, 'expected tag commit image@sha256:digest new-directory');
assert.match(tag, /^v\d+\.\d+\.\d+$/);
assert.match(revision, /^[a-f0-9]{40}$/);
assert.match(
  image,
  /^(?:ghcr\.io\/hpoenixf|127\.0\.0\.1:\d{1,5})\/fundlix-workspace@sha256:[a-f0-9]{64}$/
);
const git = (...args) => execFileSync('git', args);
assert.equal(
  git('rev-parse', 'refs/tags/' + tag + '^{commit}')
    .toString()
    .trim(),
  revision
);
const read = (file) => git('show', revision + ':' + file);
const release = JSON.parse(read('.github/release.json'));
assert.equal(release.publish, true);
assert.equal('v' + release.version, tag);
assert.equal('v' + JSON.parse(read('package.json')).version, tag);
const files = new Map(
  [
    'compose.yaml',
    'compose.preview.yaml',
    'scripts/compose/init-postgres.sh',
    'scripts/deploy/postgres-runtime.sql'
  ].map((file) => [file, read(file)])
);
files.set('preview.env', Buffer.from('FUNDLIX_PREVIEW_IMAGE=' + image + '\n'));
files.set('version.txt', Buffer.from([tag, revision, 'linux/amd64', ''].join('\n')));
files.set('preview.sh', readFileSync(new URL('./preview.sh', import.meta.url)));
mkdirSync(out);
let sums = '';
for (const [file, bytes] of files) {
  const dest = join(out, file);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, bytes, { flag: 'wx', mode: 0o644 });
  sums += createHash('sha256').update(bytes).digest('hex') + '  ' + file + '\n';
}
writeFileSync(join(out, 'SHA256SUMS'), sums, { flag: 'wx' });
console.log(
  JSON.stringify({
    tag,
    revision,
    image,
    platform: 'linux/amd64',
    manifestSha256: createHash('sha256').update(sums).digest('hex')
  })
);
