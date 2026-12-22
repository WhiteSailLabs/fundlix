import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fork, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { openSession } from '../src/session/owner.mts';
const fixture = resolve('test/fixtures/human-interaction-process.mjs');
function resume(dir, runId = '') {
  const p = spawnSync(process.execPath, [fixture, dir, runId, ''], {
    encoding: 'utf8',
    timeout: 10000
  });
  assert.equal(p.status, 0, p.stderr);
  return JSON.parse(p.stdout);
}
function expectQuestion({ outcome, models }, stage, stopPhase) {
  // Report only failure classification and presence, never session identifiers or text.
  const status = ['awaiting-response', 'completed', 'failed'].includes(outcome?.status)
    ? outcome.status
    : 'unexpected';
  const code =
    typeof outcome?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(outcome.code)
      ? outcome.code
      : 'none';
  const hasRunId = typeof outcome?.runId === 'string' && outcome.runId.length > 0;
  const hasQuestionId = typeof outcome?.questionId === 'string' && outcome.questionId.length > 0;
  const attempts = Number.isSafeInteger(models) && models >= 0 ? models : 'unknown';
  const diagnostic = `${stage} before ${stopPhase}: status=${status} code=${code} modelAttempts=${attempts} hasRunId=${hasRunId} hasQuestionId=${hasQuestionId}`;
  assert.equal(status, 'awaiting-response', diagnostic);
  assert.ok(hasRunId && hasQuestionId, diagnostic);
  return outcome;
}

test('clarification failure reports the stage and code without echoing the outcome', () => {
  const outcome = {
    status: 'failed',
    code: 'MODEL_OUTCOME_UNKNOWN',
    runId: 'do-not-echo-run-id',
    answer: 'do-not-echo-answer'
  };
  assert.throws(
    () => expectQuestion({ outcome, models: 0 }, 'second question', 'model-reserved'),
    (error) => {
      assert.match(
        error.message,
        /second question before model-reserved: status=failed code=MODEL_OUTCOME_UNKNOWN modelAttempts=0 hasRunId=true hasQuestionId=false/
      );
      assert.doesNotMatch(error.message, /do-not-echo/);
      return true;
    }
  );
});

async function killAt(dir, runId, phase) {
  return new Promise((resolve, reject) => {
    const child = fork(fixture, [dir, runId, phase], { silent: true });
    let event,
      stderr = '';
    child.stderr.on('data', (b) => (stderr += b));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 10000);
    child.on('message', (m) => {
      if (m.phase === phase) {
        event = m;
        child.kill('SIGKILL');
      }
    });
    child.on('exit', (_, signal) => {
      clearTimeout(timer);
      signal === 'SIGKILL' && event
        ? resolve(event)
        : reject(Error('child checkpoint unavailable ' + stderr));
    });
  });
}
for (const phase of ['result-committed', 'result-consumed', 'model-reserved'])
  test('second answer original-process kill at ' + phase, async () => {
    await mkdir('test-output', { recursive: true });
    const dir = await mkdtemp(resolve('test-output/interaction-kill-'));
    let store;
    try {
      let out = expectQuestion(resume(dir), 'initial question', phase);
      store = await openSession({ directory: dir });
      store.receiveResponse({
        runId: out.runId,
        questionId: out.questionId,
        responseId: 'first',
        text: 'one'
      });
      store.close();
      store = null;
      out = expectQuestion(resume(dir, out.runId), 'second question', phase);
      store = await openSession({ directory: dir });
      store.receiveResponse({
        runId: out.runId,
        questionId: out.questionId,
        responseId: 'second',
        text: 'two'
      });
      const definition = store.inspect(out.runId).definition;
      store.close();
      store = null;
      await killAt(dir, out.runId, phase);
      await delay(1100);
      const resumed = resume(dir, out.runId);
      store = await openSession({ directory: dir, readOnly: true });
      const saved = store.inspect(out.runId);
      assert.deepEqual(saved.definition, definition);
      assert.equal(store.responseHistory(out.runId).filter((f) => f.adoption).length, 2);
      assert.equal(
        saved.snapshot.messages.filter(
          (m) => m.role === 'tool' && m.result.value?.kind === 'human-interaction@1'
        ).length,
        2
      );
      assert.deepEqual(saved.rootUsage, { model: 3, tool: 2 });
      if (phase === 'model-reserved') {
        assert.equal(resumed.models, 0);
        assert.equal(resumed.outcome.code, 'MODEL_OUTCOME_UNKNOWN');
        assert.equal(saved.snapshot.gatewayOutcome, 'unknown');
      } else {
        assert.equal(resumed.outcome.status, 'completed', resumed.outcome.code);
        assert.equal(resumed.outcome.answer, 'one / two');
      }
    } finally {
      store?.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
