import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const run = (...args) =>
  spawnSync(process.execPath, args, {
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
    timeout: 20000
  });
function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'lab-wake-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const instant = Date.now() - 1000;
  const adapter = 'engineering/kafka-schedule/occurrence.mjs';
  const confirm = run(adapter, 'confirm', directory, String(instant));
  assert.equal(confirm.status, 0, confirm.stderr);
  const event = JSON.parse(confirm.stdout);
  assert.deepEqual(Object.keys(event).sort(), ['reference', 'runId', 'schema']);
  assert.equal(event.schema, 'fundlix-schedule-wake@1');
  return {
    event,
    directory,
    instant,
    consume: (ref = event.reference) =>
      run(adapter, 'consume', directory, String(instant), JSON.stringify(ref))
  };
}
test('lab wake binds the confirmation and replays the same original publication without another dispatch', (t) => {
  const { event, consume } = fixture(t);
  assert.notEqual(consume({ ...event.reference, confirmationHash: '0'.repeat(64) }).status, 0);
  const result = consume();
  assert.equal(result.status, 0, result.stderr);
  const first = JSON.parse(result.stdout);
  assert.equal(first.runId, event.runId);
  assert.equal(first.calls, 4);
  assert.deepEqual(first.usage, { model: 4, tool: 3 });
  assert.equal(first.progress.schemaVersion, 'run-progress@1');
  assert.match(first.report, /^[a-f0-9]{64}$/);
  assert.deepEqual(JSON.parse(consume().stdout), { ...first, calls: 0 });
});
test('transport replay stops at an unsettled original Run', (t) => {
  const { event, directory, instant, consume } = fixture(t);
  const original = run(
    'test/fixtures/schedule-process.mjs',
    JSON.stringify({
      operation: 'materialize',
      directory,
      reference: event.reference,
      clock: instant
    })
  );
  assert.equal(original.status, 0, original.stderr);
  assert.equal(JSON.parse(original.stdout).result.runId, event.runId);
  const stopped = consume();
  assert.notEqual(stopped.status, 0);
  assert.match(stopped.stderr, /explicit owner recovery/);
});
