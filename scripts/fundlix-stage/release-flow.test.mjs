import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runRelease } from './release-flow.mjs';

const commit = 'a'.repeat(40);
const plan = 'b'.repeat(64);
const reviewFingerprint = 'c'.repeat(64);
const counts = { sent: 10, originals: 10, qualified: 10, unknown: 0 };
const stage = {
  code: 'BATCH_OBSERVED',
  candidate: commit,
  planSha256: plan,
  releaseEligible: true,
  counts,
  reviewFingerprint
};
const make = (stageValue = stage, pubValue) => {
  const seen = [];
  return {
    seen,
    hooks: {
      prepare: async ({ version }) => {
        seen.push('prepare');
        return {
          code: 'CANDIDATE_READY',
          version,
          candidate: commit,
          planSha256: plan
        };
      },
      stage: async () => {
        seen.push('stage');
        if (stageValue instanceof Error) throw stageValue;
        return stageValue;
      },
      publish: async ({ version }) => {
        seen.push('publish');
        return pubValue ?? { code: 'PUBLISHED_VERIFIED', version, candidate: commit };
      }
    }
  };
};
test('one entry runs all managed phases across stable versions without leaking hook fields', async () => {
  for (const version of ['3.7.4', '42.2.19']) {
    const { hooks, seen } = make({
      ...stage,
      untrustedLine: 'test-private-label'
    });
    const events = [];
    const out = await runRelease(version, hooks, (x) => events.push(x));
    assert.equal(out.code, 'PUBLISHED_VERIFIED');
    assert.deepEqual(seen, ['prepare', 'stage', 'publish']);
    assert.equal(out.counts.qualified, 10);
    assert(!JSON.stringify(events).includes('test-private-label'));
  }
});
test('drift, unknown and failed qualification never run publisher', async () => {
  for (const [s, code] of [
    [{ ...stage, candidate: 'e'.repeat(40) }, 'STAGE_RESULT_BINDING_INVALID'],
    [{ ...stage, counts: { ...counts, unknown: 1 } }, 'STAGE_BATCH_INCOMPLETE'],
    [{ ...stage, code: 'ASK_TIMEOUT_RESULT_UNKNOWN' }, 'ASK_TIMEOUT_RESULT_UNKNOWN'],
    [{ ...stage, releaseEligible: false }, 'STAGE_QUALIFICATION_NOT_MET'],
    [{ ...stage, reviewFingerprint: null }, 'PUBLICATION_INPUT_NOT_READY']
  ]) {
    const { hooks, seen } = make(s);
    assert.equal((await runRelease('8.9.2', hooks)).code, code);
    assert.deepEqual(seen, ['prepare', 'stage']);
  }
});
test('invalid versions fail before any hook; publisher must prove exact candidate', async () => {
  const { hooks, seen } = make(stage, {
    code: 'PUBLISHED_VERIFIED',
    version: '8.9.2',
    candidate: 'd'.repeat(40)
  });
  assert.equal((await runRelease('../8.9.2', hooks)).code, 'INVALID_VERSION');
  assert.deepEqual(seen, []);
  assert.equal((await runRelease('8.9.2', hooks)).code, 'RELEASE_READBACK_MISMATCH');
});
test('Stage timeout does not call publisher and tells caller to read same runs', async () => {
  const { hooks, seen } = make(Object.assign(Error('timed out'), { code: 'HOOK_TIMEOUT' }));
  const out = await runRelease('8.9.2', hooks);
  assert.equal(out.code, 'PHASE_TIMED_OUT');
  assert.equal(out.next, 'READ_SAME_RUNS_ONLY');
  assert.deepEqual(seen, ['prepare', 'stage']);
});

test('a non-publication hook cannot manufacture the terminal publish state', async () => {
  const { hooks, seen } = make();
  hooks.prepare = async () => ({ code: 'PUBLISHED_VERIFIED' });
  const out = await runRelease('8.9.2', hooks);
  assert.equal(out.phase, 'prepare');
  assert.equal(out.code, 'INVALID_HOOK_OUTPUT');
  assert.deepEqual(seen, []);
});

const controllerScript = fileURLToPath(new URL('./release-flow.mjs', import.meta.url));
const privateLabel = 'private-not-for-stdout';

function controllerFixture(t) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'managed-controller-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const phaseNames = ['prepare', 'stage', 'publish'];
  const marker = join(dir, 'unexpected-execution');
  const conf = join(dir, privateLabel + '.json');
  const hooks = Object.fromEntries(
    phaseNames.map((phase) => {
      const path = join(dir, privateLabel + '-' + phase);
      writeFileSync(
        path,
        `#!/bin/sh
printf '%s' '${phase}' >> '${marker}'
`,
        { mode: 0o700 }
      );
      return [phase, { path, timeoutSeconds: 12 }];
    })
  );
  const write = (value = hooks) =>
    writeFileSync(conf, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 });
  const invoke = (version, file = conf, flags = ['--preflight-only']) => {
    const env = { ...process.env };
    if (file === null) delete env.FUNDLIX_RELEASE_EXECUTOR_CONFIG;
    else env.FUNDLIX_RELEASE_EXECUTOR_CONFIG = file;
    const r = spawnSync(process.execPath, [controllerScript, version, ...flags], {
      env,
      encoding: 'utf8'
    });
    assert.equal(r.error, undefined);
    assert.equal(r.signal, null);
    assert.equal(r.stderr, '');
    assert.equal(existsSync(marker), false, 'preflight must not spawn any phase hook');
    assert(!r.stdout.includes(privateLabel), 'never disclose configured path or private data');
    assert(!r.stdout.includes(dir), 'never disclose resolved path');
    const x = JSON.parse(r.stdout.trim());
    assert.deepEqual(Object.keys(x).sort(), ['code', 'next', 'phase', 'time']);
    return { code: x.code, phase: x.phase, status: r.status };
  };
  return { dir, conf, hooks, write, invoke };
}

test('controller-only preflight finds all hooks without executing them for different versions', (t) => {
  const x = controllerFixture(t);
  x.write();
  for (const v of ['4.9.2', '50.16.0']) {
    assert.deepEqual(x.invoke(v), {
      code: 'MANAGED_EXECUTOR_CONFIG_READY',
      phase: 'prepare',
      status: 0
    });
  }
  assert.equal(x.invoke('../malformed').code, 'INVALID_VERSION');
  assert.equal(x.invoke('4.9.2', x.conf, ['--preflight-only', '--extra']).code, 'INVALID_VERSION');
});

test('controller preflight separates unset, missing, noncanonical, unsafe and malformed config', (t) => {
  const x = controllerFixture(t);
  assert.equal(x.invoke('4.9.2', null).code, 'MANAGED_EXECUTOR_CONFIG_NOT_SET');
  assert.equal(x.invoke('4.9.2').code, 'MANAGED_EXECUTOR_CONFIG_MISSING');
  assert.equal(x.invoke('4.9.2', './private').code, 'MANAGED_EXECUTOR_CONFIG_NONCANONICAL');
  x.write();
  const alias = join(x.dir, 'controller-alias');
  symlinkSync(x.conf, alias);
  assert.equal(x.invoke('4.9.2', alias).code, 'MANAGED_EXECUTOR_CONFIG_NONCANONICAL');
  const directory = join(x.dir, 'not-config');
  mkdirSync(directory, { mode: 0o700 });
  assert.equal(x.invoke('4.9.2', directory).code, 'MANAGED_EXECUTOR_CONFIG_UNSAFE');
  chmodSync(x.conf, 0o644);
  assert.equal(x.invoke('4.9.2').code, 'MANAGED_EXECUTOR_CONFIG_UNSAFE');
  chmodSync(x.conf, 0o600);
  x.write(' '.repeat(32769));
  assert.equal(x.invoke('4.9.2').code, 'MANAGED_EXECUTOR_CONFIG_UNSAFE');
  if (typeof process.geteuid === 'function' && process.geteuid() !== 0) {
    x.write();
    chmodSync(x.conf, 0o000);
    assert.equal(x.invoke('4.9.2').code, 'MANAGED_EXECUTOR_CONFIG_UNREADABLE');
    chmodSync(x.conf, 0o600);
  }
  for (const invalid of [privateLabel + '{', 'null', '[]']) {
    x.write(invalid);
    const result = x.invoke('4.9.2');
    assert.equal(result.code, 'MANAGED_EXECUTOR_CONFIG_MALFORMED');
    assert.equal(result.status, 2);
  }
  assert.equal(x.invoke('4.9.2', x.conf, []).code, 'MANAGED_EXECUTOR_CONFIG_UNAVAILABLE');
});

test('controller preflight identifies the first invalid phase without invoking earlier valid hooks', (t) => {
  const x = controllerFixture(t);
  for (const phase of ['prepare', 'stage', 'publish']) {
    for (const invalid of [
      { ...x.hooks[phase], timeoutSeconds: 0 },
      { ...x.hooks[phase], path: join(x.dir, 'missing', privateLabel) },
      null
    ]) {
      x.write({ ...x.hooks, [phase]: invalid });
      assert.deepEqual(x.invoke('4.9.2'), {
        code: 'MANAGED_EXECUTOR_HOOK_INVALID',
        phase,
        status: 2
      });
    }
  }
  x.write();
  chmodSync(x.hooks.publish.path, 0o600);
  assert.equal(x.invoke('4.9.2').phase, 'publish');
  assert.equal(x.invoke('4.9.2').code, 'MANAGED_EXECUTOR_HOOK_INVALID');
  chmodSync(x.hooks.publish.path, 0o722);
  assert.equal(x.invoke('4.9.2').code, 'MANAGED_EXECUTOR_HOOK_INVALID');
});

test('normal CLI uses the existing qualification decision before starting publisher', (t) => {
  const x = controllerFixture(t);
  const prepare = {
    code: 'CANDIDATE_READY',
    version: '4.9.2',
    candidate: commit,
    planSha256: plan
  };
  const stageBase = { ...stage, version: '4.9.2' };
  const publish = { code: 'PUBLISHED_VERIFIED', version: '4.9.2', candidate: commit };
  const publishMarker = join(x.dir, 'published');
  const rewriteHook = (phase, contents, writeMarker = '') =>
    writeFileSync(
      x.hooks[phase].path,
      `#!/bin/sh
${writeMarker}
printf '%s\\n' '${JSON.stringify(contents)}'
`
    );
  const normal = () =>
    spawnSync(process.execPath, [controllerScript, '4.9.2'], {
      env: { ...process.env, FUNDLIX_RELEASE_EXECUTOR_CONFIG: x.conf },
      encoding: 'utf8'
    });
  x.write();
  rewriteHook('prepare', prepare);
  rewriteHook('stage', { ...stageBase, releaseEligible: false });
  rewriteHook('publish', publish, `touch '${publishMarker}'`);
  const blocked = normal();
  assert.equal(blocked.status, 2);
  assert.equal(
    JSON.parse(blocked.stdout.trim().split('\n').at(-1)).code,
    'STAGE_QUALIFICATION_NOT_MET'
  );
  assert.equal(existsSync(publishMarker), false);
  rewriteHook('stage', stageBase);
  const passed = normal();
  assert.equal(passed.status, 0);
  assert.equal(JSON.parse(passed.stdout.trim().split('\n').at(-1)).code, 'PUBLISHED_VERIFIED');
  assert.equal(existsSync(publishMarker), true);
});

test('tiered release binds checked size across prepare/Stage/publish and rejects quality or health drift', async () => {
  for (const total of [10, 20, 30]) {
    const version = '3.1.9', q = total * 9 / 10;
    const binding = { version, candidate: commit, planSha256: plan, questionCount: total,minPassRateBps:9000,minQualified:q };
    const c = { sent: total, originals: total, qualified: q, unknown: 0, redline: 0, unscored: 0, flowFaults: 0, runtimeFaults: 0 };
    const proof = { ...stage, ...binding, policyId: 'stage-native-tiered-90-quality-v1', runtimeHealthy: true, counts: c, qualificationCode: `SAME_BATCH_${q}_OF_${total}_QUALITY_ONLY` };
    for (const [delta, ok] of [[{}, true], [{ questionCount: null }, false], [{ version: '9.9.9' }, false], [{minPassRateBps:9500},false], [{minQualified:0},false],
      [{ runtimeHealthy: false }, false], [{ counts: { ...c, qualified: q - 1 } }, false],
      [{ policyId: 'wrong' }, false], [{ qualificationCode: 'WRONG' }, false], ...['redline', 'unscored', 'flowFaults', 'runtimeFaults'].map(k => [{ counts: { ...c, [k]: 1 } }, false])]) {
      const got = []; const out = await runRelease(version, {
        prepare: () => ({ code: 'CANDIDATE_READY', ...binding }),
        stage: ref => { assert.deepEqual(ref, binding); return { ...proof, ...delta }; },
        publish: ref => { got.push(ref); return { code: 'PUBLISHED_VERIFIED', ...binding }; }
      });
      assert.equal(out.code === 'PUBLISHED_VERIFIED', ok);
      assert.equal(got.length, ok ? 1 : 0);
      if (ok) assert.deepEqual(got[0], { ...binding, reviewFingerprint });
    }
  }
});
