import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { waitForDriverPort, withDriverStartupRetry } from './chrome-driver-start.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const driver = 'chromedriver';
export const hasBrowser =
  spawnSync(driver, ['--version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('google-chrome', ['--version'], { stdio: 'ignore' }).status === 0;

// Creating the first browser process is different from commanding an existing
// session. Leave headroom under the real PDF test's unchanged 30s outer budget.
export async function postChromeDriver(base, path, body, testSignal) {
  const opening = path === '/session';
  const phase = opening ? 'session creation' : path.replace(/^\/session\/[^/]+/, '');
  const budget = opening ? 18_000 : 10_000;
  const deadline = AbortSignal.timeout(budget);
  const signal = testSignal === undefined ? deadline : AbortSignal.any([testSignal, deadline]);
  try {
    signal.throwIfAborted();
    const res = await fetch(base + path, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    });
    assert.ok(res.ok, 'ChromeDriver returned HTTP ' + res.status);
    return (await res.json()).value;
  } catch (error) {
    const timedOut = signal.reason === deadline.reason && deadline.aborted;
    const detail = timedOut ? ' (deadline ' + budget + 'ms)' : '';
    throw Error('ChromeDriver failed during ' + phase + detail, {
      cause: error
    });
  }
}

export function openSystemChrome(t) {
  return withDriverStartupRetry(
    () => openSystemChromeOnce(t),
    (message) => t.diagnostic?.(message)
  );
}

async function openSystemChromeOnce(t) {
  // Keep browser descendants in a group owned by this test. A failed session
  // creation can leave Chrome running before a WebDriver session ID exists.
  const grouped = process.platform !== 'win32';
  const child = spawn(driver, ['--port=0'], {
    detached: grouped,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const exited = new Promise((resolve) => {
    child.once('exit', resolve);
    child.once('error', resolve);
  });
  let base, session, closing;
  function signal(value) {
    if (!child.pid) return;
    try {
      if (grouped) process.kill(-child.pid, value);
      else child.kill(value);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  const close = () =>
    (closing ??= (async () => {
      if (session)
        await fetch(base + '/session/' + session, {
          method: 'DELETE',
          signal: AbortSignal.timeout(2500)
        }).catch(() => {});
      try {
        signal('SIGTERM');
        await delay(250);
        // The driver's exit alone is insufficient: a descendant may still hold
        // its pipe, and a hanging Chrome process must not hold the whole shard.
        signal('SIGKILL');
      } finally {
        child.stdout.destroy();
        child.stderr.destroy();
        await Promise.race([exited, delay(1000, undefined, { ref: false })]);
        if (child.exitCode === null && child.signalCode === null) {
          child.unref();
          if (child.pid) throw Error('Local ChromeDriver did not exit after cleanup');
        }
      }
    })());
  t.after(close);
  try {
    const port = await waitForDriverPort(child);
    base = 'http://127.0.0.1:' + port;
    const post = (path, body) => postChromeDriver(base, path, body, t.signal);
    session = (
      await post('/session', {
        capabilities: {
          alwaysMatch: {
            browserName: 'chrome',
            'goog:chromeOptions': {
              args: ['--headless', '--disable-dev-shm-usage']
            }
          }
        }
      })
    ).sessionId;
    assert.ok(session, 'ChromeDriver returned no session ID');
    const command = (path, body) => post('/session/' + session + path, body);
    const js = (script, ...args) => command('/execute/sync', { script, args });
    async function until(script) {
      for (let n = 0; n < 80; n++) {
        if (await js(script)) return;
        await delay(50);
      }
      assert.fail('Expected local browser state was not reached: ' + script);
    }
    return { command, js, until };
  } catch (error) {
    // Startup can fail before a session is returned. Clean up immediately;
    // the registered hook is idempotent when the test runner invokes it.
    await close();
    throw error;
  }
}
