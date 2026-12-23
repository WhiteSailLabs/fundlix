import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, writeFile, symlink, unlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const cliPath = resolve('src/deploy-doctor-cli.mjs');
const execute = promisify(execFile);
const runCli = async (entry, ...args) => {
  try {
    const { stdout, stderr } = await execute(process.execPath, [entry, ...args], {
      encoding: 'utf8',
      timeout: 10000,
      env: { ...process.env, ETF_GUI_PROVIDER_KEY: '' }
    });
    return { code: 0, stdout, stderr };
  } catch (e) {
    return { code: e.code, stdout: e.stdout, stderr: e.stderr };
  }
};
const cli = (...args) => runCli(cliPath, ...args);
const sourceAliases = { gui: 'node src/gui-cli.mjs', workspace: 'node src/gui-cli.mjs' };
const archiveAliases = { gui: 'node dist/src/gui-cli.mjs', workspace: 'node dist/src/gui-cli.mjs' };
async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/doctor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
test('first-start and optional services are distinct from missing required config', async (t) => {
  const directory = await fixture(t);
  const result = await cli('--json', '--project', directory);
  assert.equal(result.code, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.schemaVersion, 'deploy-doctor@1');
  assert.equal(report.checks.installation.code, 'READY');
  assert.equal(report.checks.runtime.code, 'SUPPORTED');
  assert.equal(report.checks.configuration.code, 'PROJECT_NOT_INITIALIZED');
  assert.equal(report.checks.permissions.code, 'ACCESSIBLE');
  assert.equal(report.checks.health.status, 'skipped');
  const live = await cli('--json', '--mode', 'live', '--project', directory);
  assert.equal(live.code, 1, live.stderr);
  assert.equal(JSON.parse(live.stdout).checks.configuration.code, 'LIVE_CONFIG_REQUIRED');
});
test('doctor accepts only a complete union of bounded Node ranges', async (t) => {
  const directory = await fixture(t);
  const current = process.versions.node;
  const major = Number(current.split('.')[0]);
  await mkdir(join(directory, 'src'));
  await writeFile(join(directory, 'src', 'gui-cli.mjs'), '');
  await writeFile(
    join(directory, 'package-lock.json'),
    JSON.stringify({
      lockfileVersion: 3,
      packages: { '': { name: 'open-etf-agent', version: '1.3.13' } }
    })
  );
  for (const [node, code] of [
    [`>=1.0.0 <2 || >=${current} <${major + 1}`, 'SUPPORTED'],
    [`>=1.0.0 <2 || >=${major + 1}.0.0 <${major + 2}`, 'NODE_UNSUPPORTED'],
    [`>=${current} <${major + 1} || *`, 'ENGINE_RANGE_UNAVAILABLE'],
    [`>=${current} <${major + 1} || >=2.0.0 <2`, 'ENGINE_RANGE_UNAVAILABLE']
  ]) {
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({
        name: 'open-etf-agent',
        version: '1.3.13',
        scripts: sourceAliases,
        engines: { node },
        dependencies: {}
      })
    );
    const result = await cli('--json', '--root', directory, '--project', directory);
    assert.equal(JSON.parse(result.stdout).checks.runtime.code, code, node);
  }
});

test('version mismatch and inaccessible path are separate, with no path or config content in the report', async (t) => {
  const directory = await fixture(t);
  const path = join(directory, 'private-configuration-name');
  await writeFile(path, 'sensitive-private-contents');
  const linked = join(directory, 'untrusted-project');
  await symlink(directory, linked);
  const result = await cli(
    '--json',
    '--project',
    linked,
    '--expect-version',
    '0.0.0',
    '--expect-node',
    '1.2.3',
    '--mode',
    'live',
    '--live-config',
    path
  );
  assert.equal(result.code, 1, result.stderr);
  assert.doesNotMatch(
    result.stdout + result.stderr,
    /private-configuration-name|sensitive-private-contents|untrusted-project/
  );
  const report = JSON.parse(result.stdout);
  assert.equal(report.checks.runtime.code, 'VERSION_MISMATCH');
  assert.equal(report.checks.permissions.code, 'DIRECTORY_UNSAFE');
  assert.equal(report.checks.configuration.code, 'LIVE_CONFIG_INVALID');
});
test('actual loopback HEAD only and service down have separate outcomes', async (t) => {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push([req.method, req.url]);
    res.writeHead(200, {
      'content-type': 'text/html',
      'referrer-policy': 'no-referrer',
      'cross-origin-resource-policy': 'same-origin'
    });
    res.end(req.method === 'HEAD' ? undefined : 'private business body');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const port = String(server.address().port);
  let result = await cli('--json', '--port', port);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).checks.health.code, 'HTTP_RESPONDING');
  assert.deepEqual(requests, [['HEAD', '/']]);
  assert.doesNotMatch(result.stdout, /private business body/);
  await new Promise((resolve) => server.close(resolve));
  result = await cli('--json', '--port', port);
  assert.equal(result.code, 1);
  assert.equal(JSON.parse(result.stdout).checks.health.code, 'SERVICE_UNREACHABLE');
});
test('uninstalled dependencies are reported independently, and unsafe options are refused', async (t) => {
  const directory = await fixture(t);
  await mkdir(join(directory, 'src'));
  await writeFile(join(directory, 'src', 'gui-cli.mjs'), '');
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({
      name: 'open-etf-agent',
      version: '0.51.0',
      scripts: sourceAliases,
      engines: { node: '>=26.8.1 <27' },
      dependencies: { zod: '4.6.7' }
    })
  );
  await writeFile(
    join(directory, 'package-lock.json'),
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { name: 'open-etf-agent', version: '0.51.0' },
        'node_modules/zod': { version: '4.6.7' }
      }
    })
  );
  const result = await cli('--json', '--root', directory);
  assert.equal(result.code, 1);
  assert.equal(JSON.parse(result.stdout).checks.installation.code, 'DEPENDENCIES_INCOMPLETE');
  assert.equal((await cli('--port', 'https://example.com')).code, 2);
  assert.match((await cli()).stdout, /Installation/);
});

test('real offline GUI answers the check without reading its workspace or starting work', async (t) => {
  const directory = join(await fixture(t), 'project');
  const { startLocalGui } = await import('../src/gui-host/server.mts');
  const gui = await startLocalGui({ projectDir: directory });
  t.after(() => gui.close());
  const result = await cli('--json', '--project', directory, '--port', new URL(gui.origin).port);
  assert.equal(result.code, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.checks.health.code, 'HTTP_RESPONDING');
  assert.equal(report.checks.health.serviceVersion, null);
  assert.equal(report.checks.configuration.code, 'CONFIG_PRESENT');
});

test('missing launch environment and redirects are reported without disclosing values', async (t) => {
  const config = join(await fixture(t), 'local-live.json');
  await writeFile(
    config,
    JSON.stringify({
      gateway: {
        provider: 'synthetic',
        endpoint: 'https://example.com/v1/chat/completions',
        model: 'synthetic-model',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY',
        stream: false
      },
      limits: { model: 2 }
    })
  );
  const live = await cli('--json', '--mode', 'live', '--live-config', config);
  assert.equal(JSON.parse(live.stdout).checks.configuration.code, 'LIVE_ENV_REQUIRED');
  assert.doesNotMatch(live.stdout, /example\.com|synthetic-model/);
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    res.writeHead(302, { location: 'https://example.com/secret' });
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const result = await cli('--json', '--port', String(server.address().port));
  assert.equal(JSON.parse(result.stdout).checks.health.code, 'UNEXPECTED_HTTP_RESPONSE');
  assert.deepEqual(requests, ['/']);
  assert.doesNotMatch(result.stdout, /example\.com|secret/);
});

async function archiveFixture(t) {
  const root = await fixture(t),
    node = process.versions.node;
  const version = '2.0.1',
    name = 'open-etf-agent';
  const pkg = {
    name,
    version,
    scripts: archiveAliases,
    engines: { node: `>=${node} <${Number(node.split('.')[0]) + 1}` },
    dependencies: {}
  };
  const lock = JSON.stringify({ lockfileVersion: 3, packages: { '': { name, version } } });
  const receipt = [
    'version=' + version,
    'commit=' + '1'.repeat(40),
    'tree=' + '2'.repeat(40),
    'node=' + node,
    'npm=11.21.3',
    'platform=linux/x64',
    'lock_sha256=' + createHash('sha256').update(lock).digest('hex'),
    ''
  ].join('\n');
  const entry = join(root, 'dist/src/deploy-doctor-cli.mjs');
  await mkdir(join(root, 'dist/src/deploy'), { recursive: true });
  await copyFile(cliPath, entry);
  await copyFile(
    resolve('src/deploy/doctor-cli.mts'),
    join(root, 'dist/src/deploy/doctor-cli.mts')
  );
  await copyFile(resolve('src/deploy/doctor.mts'), join(root, 'dist/src/deploy/doctor.mts'));
  await writeFile(join(root, 'package.json'), JSON.stringify(pkg));
  await writeFile(join(root, 'package-lock.json'), lock);
  await writeFile(join(root, 'release.receipt'), receipt);
  await writeFile(
    join(root, 'dist/src/gui-cli.mjs'),
    'throw Error("doctor must not launch the GUI");\n'
  );
  return { root, entry, lock, receipt, pkg };
}

test('the shipped command detects an archive with or without explicit --root', async (t) => {
  const { root, entry, pkg } = await archiveFixture(t);
  for (const args of [[], ['--root', root]]) {
    const result = await runCli(entry, '--json', '--expect-version', pkg.version, ...args);
    assert.equal(result.code, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.checks.installation.code, 'READY');
    assert.equal(report.checks.runtime.app, pkg.version);
    assert.equal(report.checks.health.code, 'PROBE_NOT_REQUESTED');
  }
});

test('a staged manifest does not allow mixed, missing, tampered or linked archive layout', async (t) => {
  for (const kind of [
    'no receipt',
    'no entry',
    'wrong version',
    'wrong lock bytes',
    'mixed launcher aliases',
    'mixed source tree',
    'linked entry',
    'linked receipt'
  ]) {
    await t.test(kind, async (t) => {
      const { root, entry, lock, receipt, pkg } = await archiveFixture(t);
      const receiptPath = join(root, 'release.receipt');
      const gui = join(root, 'dist/src/gui-cli.mjs');
      if (kind === 'no receipt') await unlink(receiptPath);
      if (kind === 'no entry') await unlink(gui);
      if (kind === 'wrong version') await writeFile(receiptPath, receipt.replace('2.0.1', '2.0.2'));
      if (kind === 'wrong lock bytes')
        await writeFile(join(root, 'package-lock.json'), lock + '\n');
      if (kind === 'mixed launcher aliases')
        await writeFile(
          join(root, 'package.json'),
          JSON.stringify({
            ...pkg,
            scripts: { ...archiveAliases, gui: sourceAliases.gui }
          })
        );
      if (kind === 'mixed source tree') await mkdir(join(root, 'src'));
      if (kind === 'linked entry' || kind === 'linked receipt') {
        const path = kind === 'linked entry' ? gui : receiptPath;
        const target = path + '.original';
        await copyFile(path, target);
        await unlink(path);
        await symlink(target, path);
      }
      const result = await runCli(entry, '--json');
      assert.equal(result.code, 1);
      assert.equal(JSON.parse(result.stdout).checks.installation.code, 'INSTALLATION_INCOMPLETE');
    });
  }
});

test('doctor scopes runtime support to the requested target without claiming Workspace readiness', async (t) => {
  const { diagnoseDeployment } = await import('../src/deploy/doctor.mts');
  const projectDir = await fixture(t);
  for (const [target, nodeVersion, code] of [
    ['cli', '24.12.0', 'SUPPORTED'],
    ['cli', '24.11.9', 'NODE_UNSUPPORTED'],
    ['cli', '22.23.2', 'SUPPORTED'],
    ['workspace', '24.12.0', 'NODE_UNSUPPORTED'],
    ['workspace', '26.15.0', 'NODE_UNSUPPORTED'],
    ['workspace', '26.15.1', 'SUPPORTED'],
    ['cli', 'unknown', 'RUNTIME_UNKNOWN'],
    ['workspace', '', 'RUNTIME_UNKNOWN']
  ]) {
    const report = await diagnoseDeployment({ projectDir, target, nodeVersion });
    assert.equal(report.target, target);
    assert.equal(report.checks.runtime.code, code, target + ':' + nodeVersion);
    assert.equal(report.checks.health.status, 'skipped');
    if (code === 'RUNTIME_UNKNOWN') assert.equal(report.checks.runtime.status, 'skipped');
  }
});

test('doctor target is opt-in, visible in text and JSON, and validated', async (t) => {
  const directory = await fixture(t);
  const run = (...args) => cli('--project', directory, ...args);
  const original = await run('--json');
  assert.equal(Object.hasOwn(JSON.parse(original.stdout), 'target'), false);
  const scoped = await run('--json', '--target', 'cli');
  assert.equal(scoped.code, 0, scoped.stderr);
  assert.equal(JSON.parse(scoped.stdout).target, 'cli');
  assert.match((await run('--target', 'workspace')).stdout, /Target: workspace/);
  assert.equal((await run('--target', 'server')).code, 2);
  assert.equal((await run('--target', 'cli', '--mode', 'live')).code, 2);
});

for (const [name, expectation] of [
  ['Node', { expectedNode: '26.15.1' }],
  ['release', { expectedVersion: '9999.0.0' }]
]) {
  test('explicit ' + name + ' mismatch takes precedence over unknown runtime', async (t) => {
    const { diagnoseDeployment } = await import('../src/deploy/doctor.mts');
    const projectDir = await fixture(t);
    for (const nodeVersion of ['26.15.1-rc.1', 'unknown']) {
      for (const target of ['workspace', 'cli', undefined]) {
        const options = { projectDir, target, nodeVersion };
        const report = await diagnoseDeployment({ ...options, ...expectation });
        assert.equal(report.checks.runtime.code, 'VERSION_MISMATCH');
        assert.equal(report.checks.runtime.status, 'error');
        assert.equal(report.ok, false);
        const original = await diagnoseDeployment(options);
        assert.equal(original.checks.runtime.code, target ? 'RUNTIME_UNKNOWN' : 'NODE_UNSUPPORTED');
      }
    }
  });
}
