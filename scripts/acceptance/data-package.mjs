// Opt in to downloading a public package. Do not use the caller's npm config or install scripts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const name = '@fundlix/data';
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const locked = json('package-lock.json').packages['node_modules/' + name];
const version = json('package.json').optionalDependencies[name];
assert.match(version, /^\d+\.\d+\.\d+$/);
assert.equal(locked.version, version);
assert.equal(
  locked.resolved,
  'https://registry.npmjs.org/@fundlix/data/-/data-' + version + '.tgz'
);
const temp = mkdtempSync(join(tmpdir(), 'fundlix-data-install-'));
const app = join(temp, 'app');
const run = (cwd, file, ...args) =>
  execFileSync(file, args, {
    cwd,
    env: {
      HOME: temp,
      PATH: process.env.PATH,
      LANG: 'C',
      npm_config_ignore_scripts: 'true',
      npm_config_registry: 'https://registry.npmjs.org/',
      npm_config_audit: 'false',
      npm_config_fund: 'false'
    },
    encoding: 'utf8',
    timeout: 120000,
    stdio: ['ignore', 'pipe', 'inherit']
  });
const pack = (cwd, spec) =>
  JSON.parse(run(cwd, 'npm', 'pack', '--ignore-scripts', '--json', spec))[0];
try {
  mkdirSync(app);
  const published = pack(temp, name + '@' + version);
  const tar = join(temp, published.filename);
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync(tar)).digest('base64');
  assert.equal(integrity, locked.integrity);
  writeFileSync(join(app, 'package.json'), '{"private":true,"type":"module"}');
  run(app, 'npm', 'install', '--offline', '--ignore-scripts', '--save-exact', tar);
  assert.deepEqual(Object.keys(json(join(app, 'package-lock.json')).packages).sort(), [
    '',
    'node_modules/' + name
  ]);
  const installed = join(app, 'node_modules', name);
  const pkg = json(join(installed, 'package.json'));
  assert.equal(pkg.name, name);
  assert.equal(pkg.version, version);
  assert.equal(pkg.license, 'MIT');
  const imported = `
import { readFund, type FundQuery, type FundObservationResult, FundDataError } from '@fundlix/data';
const query: FundQuery = { fund: { market: 'SSE', code: '510300', shareClass: null },
  on: '2028-02-29', knownBy: null, metric: 'unit-nav' };
const result: FundObservationResult = await readFund(query, []);
if (result.status !== 'missing' || result.observation !== null) throw Error('Expected missing');
try {
  await readFund({ ...query, private: true }, []);
  throw Error('Invalid query accepted');
} catch (error) {
  if (!(error instanceof FundDataError) || error.code !== 'FUND_DATA_INVALID_CONTRACT') throw error;
}
`;
  writeFileSync(join(app, 'consume.mts'), imported);
  run(
    app,
    process.execPath,
    resolve('node_modules/typescript/bin/tsc'),
    '--module',
    'NodeNext',
    '--strict',
    '--target',
    'es2022',
    '--noEmit',
    'consume.mts'
  );
  run(app, process.execPath, 'consume.mts');
  const cli = JSON.parse(run(app, process.execPath, 'node_modules/.bin/fundlix-data'));
  const host = JSON.parse(
    run(
      process.cwd(),
      process.execPath,
      'node_modules/.bin/fundlix-data',
      '--input',
      'fixtures/fund-observations.v1.json'
    )
  );
  assert.deepEqual(cli, host);
  assert.equal(cli.observation.source.identityEvidence, 'synthetic');
  assert.equal(cli.observation.metric, 'unit-nav');
  for (const { path } of published.files) {
    assert.deepEqual(
      readFileSync(join(installed, path)),
      readFileSync(join('node_modules', name, path)),
      path
    );
  }
  let sourceCommit = null;
  if (process.argv[2]) {
    const repo = resolve(process.argv[2]);
    sourceCommit = run(repo, 'git', 'rev-parse', 'v' + version + '^{commit}').trim();
    const build = join(temp, 'source');
    mkdirSync(build);
    run(repo, 'git', 'archive', '--output=' + join(temp, 'source.tar'), sourceCommit);
    run(build, 'tar', '-xf', join(temp, 'source.tar'));
    run(build, 'npm', 'ci', '--ignore-scripts');
    run(build, process.execPath, 'node_modules/typescript/bin/tsc', '-p', 'tsconfig.json');
    const rebuilt = pack(build, '.');
    assert.equal(rebuilt.integrity, integrity, 'tag rebuild and registry tarball');
    const paths = (p) => p.files.map((f) => f.path).sort();
    assert.deepEqual(paths(published), paths(rebuilt));
    for (const file of paths(published)) {
      assert.deepEqual(readFileSync(join(installed, file)), readFileSync(join(build, file)), file);
    }
  }
  console.log(
    JSON.stringify({
      name,
      version,
      integrity,
      sourceCommit,
      files: published.files.length,
      typed: true,
      invalidRejected: true,
      missingPreserved: true,
      hostMatch: true,
      synthetic: true
    })
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
