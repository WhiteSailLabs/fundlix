import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { waitForDriverPort, withDriverStartupRetry } from './fixtures/chrome-driver-start.mjs';

// Stream and lifecycle events only: no system browser, real socket or credentials.
const secret = 'TOKEN=fixture-redaction-canary';
function listen(emit, ms = 1500) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null
  });
  const promise = waitForDriverPort(child, ms);
  queueMicrotask(() => emit(child));
  return promise;
}
function exit(code, signal, stderr) {
  return (child) => {
    child.stderr.write(stderr);
    child.exitCode = code;
    child.signalCode = signal;
    child.emit('close', code, signal);
  };
}
test('a single pre-port exit is diagnosed and cleaned before fresh startup; its fresh bound port is used', async () => {
  let count = 0;
  const steps = [],
    messages = [];
  const port = await withDriverStartupRetry(
    async () => {
      const id = ++count;
      steps.push('start-' + id);
      try {
        return await listen(
          id === 1
            ? exit(1, null, secret + ' EADDRINUSE')
            : (child) =>
                child.stdout.write('ChromeDriver was started successfully on port 49872.\n')
        );
      } catch (error) {
        steps.push('clean-' + id);
        throw error;
      }
    },
    (s) => messages.push(s)
  );
  assert.equal(port, 49872);
  assert.deepEqual(steps, ['start-1', 'clean-1', 'start-2']);
  assert.deepEqual(messages, [
    'attempt 1/2: ChromeDriver before port announcement: exit=1, signal=none, stderr=address in use'
  ]);
});
test('persistent pre-port failure stays red after exactly two attempts and never exposes stderr', async () => {
  const messages = [];
  await assert.rejects(
    withDriverStartupRetry(
      () => listen(exit(1, null, secret)),
      (s) => messages.push(s)
    ),
    (err) => !err.message.includes(secret) && /stderr=unclassified/.test(err.message)
  );
  assert.equal(messages.length, 2);
  assert.match(messages[1], /attempt 2\/2/);
  assert.ok(messages.every((s) => !s.includes(secret)));
});
for (const [name, emit, pattern] of [
  [
    'missing executable',
    (child) => child.emit('error', Object.assign(Error(secret), { code: 'ENOENT' })),
    /spawn=ENOENT/
  ],
  ['permission denied', exit(1, null, secret + ' Permission denied'), /stderr=denied/],
  ['cancelled', exit(null, 'SIGTERM', secret), /signal=SIGTERM/],
  ['invalid configuration', exit(1, null, 'unknown option ' + secret), /invalid configuration/],
  [
    'no usable port',
    (child) => child.stdout.write('started successfully on port 0\n'),
    /invalid port/
  ],
  ['still alive without ready announcement', () => {}, /timeout waiting for port/]
]) {
  test(name + ' fails without retry', async () => {
    let count = 0;
    await assert.rejects(
      withDriverStartupRetry(() => {
        count++;
        return listen(emit, 15);
      }),
      pattern
    );
    assert.equal(count, 1);
  });
}
test('stdout from an exited child is not accepted even if a descendant holds the pipes', async () => {
  await assert.rejects(
    listen((child) => {
      child.exitCode = 1;
      child.stderr.write('address already in use');
      child.stdout.write('ChromeDriver was started successfully on port 48262.\n');
    }, 15),
    /exit=1, signal=none, stderr=address in use/
  );
});
test('ambiguous session creation timeout and subsequent assertions are never retried', async () => {
  for (const err of [
    new DOMException('session creation timed out', 'TimeoutError'),
    new assert.AssertionError({ message: 'PDF consent must have been revoked' })
  ]) {
    let count = 0;
    await assert.rejects(
      withDriverStartupRetry(async () => {
        count++;
        await listen((child) =>
          child.stdout.write('ChromeDriver was started successfully on port 49123.\n')
        );
        throw err;
      }),
      (actual) => actual === err
    );
    assert.equal(count, 1);
  }
});

test('error output from a real process is drained and summarized before failure, without opening sockets', async () => {
  const child = spawn(
    process.execPath,
    [
      '-e',
      "process.stderr.write('x'.repeat(5000) + ' TOKEN=private-fixture EADDRINUSE'); process.exitCode=1"
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  await assert.rejects(
    waitForDriverPort(child, 3000),
    (e) =>
      e.message ===
      'ChromeDriver before port announcement: exit=1, signal=none, stderr=address in use'
  );
});

test('temporary process spawn exhaustion is retried once, not permission or missing-binary errors', async () => {
  let count = 0;
  const port = await withDriverStartupRetry(() =>
    listen(
      ++count === 1
        ? (child) => child.emit('error', Object.assign(Error(secret), { code: 'EAGAIN' }))
        : (child) => child.stdout.write('ChromeDriver was started successfully on port 41123.\n')
    )
  );
  assert.equal(port, 41123);
  assert.equal(count, 2);
});
