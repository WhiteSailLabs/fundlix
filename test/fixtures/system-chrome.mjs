import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const driver = 'chromedriver';
export const hasBrowser =
  spawnSync(driver, ['--version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('google-chrome', ['--version'], { stdio: 'ignore' }).status === 0;

export async function openSystemChrome(t) {
  const child = spawn(driver, ['--port=0'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let base, session;
  t.after(async () => {
    if (session)
      await fetch(base + '/session/' + session, {
        method: 'DELETE',
        signal: AbortSignal.timeout(2500)
      }).catch(() => {});
    child.kill();
  });
  const port = await new Promise((resolve, reject) => {
    const fail = () => reject(Error('Local ChromeDriver unavailable'));
    const timer = setTimeout(fail, 5000);
    const lines = createInterface({ input: child.stdout });
    child.once('error', fail);
    child.once('exit', fail);
    lines.on('line', (line) => {
      const match = /started successfully on port (\d+)/i.exec(line);
      if (match) {
        clearTimeout(timer);
        lines.close();
        resolve(Number(match[1]));
      }
    });
  });
  base = 'http://127.0.0.1:' + port;
  async function post(path, body) {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000)
    });
    assert.ok(res.ok, 'ChromeDriver returned HTTP ' + res.status);
    return (await res.json()).value;
  }
  session = (
    await post('/session', {
      capabilities: {
        alwaysMatch: {
          browserName: 'chrome',
          'goog:chromeOptions': { args: ['--headless', '--disable-dev-shm-usage'] }
        }
      }
    })
  ).sessionId;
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
}
