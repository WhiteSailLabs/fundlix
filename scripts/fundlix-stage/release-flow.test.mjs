import assert from 'node:assert/strict';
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
