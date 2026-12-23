import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { postChromeDriver } from './fixtures/system-chrome.mjs';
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
    new assert.AssertionError({
      message: 'PDF consent must have been revoked'
    })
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

// Exercise the real WebDriver request wrapper with a virtual clock and no sockets.
// The original PDF test still owns its 30s deadline and all its assertions.
function delayedDriver(t) {
  let elapsed = 0;
  const deadlines = new Map(),
    pending = [];
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    const ac = new AbortController();
    deadlines.set(ac, elapsed + ms);
    return ac.signal;
  });
  t.mock.method(
    globalThis,
    'fetch',
    (url, init) =>
      new Promise((resolve, reject) => {
        pending.push({ url, init, resolve });
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      })
  );
  return {
    pending,
    advance(ms) {
      elapsed += ms;
      for (const [ac, at] of deadlines) {
        if (elapsed >= at && !ac.signal.aborted)
          ac.abort(new DOMException('virtual deadline', 'TimeoutError'));
      }
    }
  };
}

test('one cold session response after 12 seconds is accepted; no redirects or second POST', async (t) => {
  const d = delayedDriver(t);
  const request = postChromeDriver('http://localhost', '/session', {}, t.signal);
  d.advance(12_000);
  assert.equal(d.pending.length, 1);
  const only = d.pending[0];
  assert.equal(only.init.signal.aborted, false);
  assert.equal(only.init.redirect, 'error');
  assert.equal(only.init.method, 'POST');
  assert.equal(only.url, 'http://localhost/session');
  only.resolve(Response.json({ value: { sessionId: 'synthetic' } }));
  assert.deepEqual(await request, { sessionId: 'synthetic' });
});

for (const [path, budget] of [
  ['/session', 18_000],
  ['/session/private-session/execute/sync', 10_000]
]) {
  test(
    'stuck ' +
      (path === '/session' ? 'new session' : 'existing command') +
      ' fails exactly once at its own deadline',
    async (t) => {
      const d = delayedDriver(t);
      const request = withDriverStartupRetry(() =>
        postChromeDriver('http://localhost', path, {}, t.signal)
      );
      d.advance(budget - 1);
      assert.equal(d.pending[0].init.signal.aborted, false);
      d.advance(1);
      await assert.rejects(
        request,
        (e) =>
          e.cause.name === 'TimeoutError' &&
          e.message.includes('deadline ' + budget + 'ms') &&
          !e.message.includes('private-session')
      );
      assert.equal(d.pending.length, 1);
    }
  );
}

test('outer test cancellation aborts a pending session read without replay or a deadline diagnosis', async (t) => {
  const ac = new AbortController(),
    d = delayedDriver(t);
  const request = withDriverStartupRetry(() =>
    postChromeDriver('http://localhost', '/session', {}, ac.signal)
  );
  ac.abort();
  await assert.rejects(
    request,
    (e) => e.cause.name === 'AbortError' && !e.message.includes('deadline')
  );
  assert.equal(d.pending.length, 1);
  await assert.rejects(postChromeDriver('http://localhost', '/session', {}, ac.signal));
  assert.equal(d.pending.length, 1);
});
