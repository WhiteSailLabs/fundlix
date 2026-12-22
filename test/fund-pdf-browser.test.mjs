import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { localBook, openFundPdfReview } from '../src/portfolio-ledger/fund-pdf-host.mts';
import { statement } from './fixtures/fund-statement.mjs';

const driver = 'chromedriver';
const hasBrowser =
  spawnSync(driver, ['--version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('google-chrome', ['--version'], { stdio: 'ignore' }).status === 0;

test(
  'installed Chrome reviews an actual synthetic PDF; an edit invalidates consent until reviewed again',
  {
    skip: hasBrowser ? false : 'System Chrome and matching ChromeDriver are not available',
    timeout: 30_000
  },
  async (t) => {
    // WebDriver is supplied by the normal public Ubuntu image; do not download a browser or driver.
    const dir = await mkdtemp(join(tmpdir(), 'fund-pdf-browser-'));
    const book = join(dir, 'ledger'),
      file = join(dir, 'synthetic.pdf');
    await mkdir(book, { mode: 0o700 });
    await writeFile(file, statement(2), { mode: 0o600 });
    const app = await openFundPdfReview(book);
    const child = spawn(driver, ['--port=0'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let base, session;
    t.after(async () => {
      if (session)
        await fetch(base + '/session/' + session, {
          method: 'DELETE',
          signal: AbortSignal.timeout(2500)
        }).catch(() => {});
      child.kill();
      app.close();
      await rm(dir, { recursive: true, force: true });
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
      assert.fail('The expected local review state was not reached');
    }
    await command('/url', { url: app.origin + '/#' + app.key });
    assert.equal(await js('return location.hash'), '');
    await js(
      "document.querySelector('#account').value='synthetic'; document.querySelector('#account').dispatchEvent(new Event('input'))"
    );
    const elementId = (await command('/element', { using: 'css selector', value: '#pdf' }))[
      'element-6066-11e4-a52e-4f735466cecf'
    ];
    await command('/element/' + elementId + '/value', { text: file });
    await until(
      "return document.querySelectorAll('#items article').length===2 && document.querySelector('#totals').textContent.includes('金额已核平')"
    );
    assert.deepEqual(await readdir(book), []);
    await js(
      "document.querySelector('#accept').click(); const name=document.querySelectorAll('article > div input')[1]; name.value += ' revised'; name.dispatchEvent(new Event('input'))"
    );
    assert.equal(
      await js(
        "return !document.querySelector('#accept').checked && document.querySelector('#accept').disabled && document.querySelector('#save').disabled"
      ),
      true
    );
    await js("document.querySelector('#review').click()");
    await until(
      "return !document.querySelector('#accept').disabled && document.querySelector('#save').disabled && document.querySelector('#totals').textContent.includes('金额已核平')"
    );
    assert.deepEqual(await readdir(book), []);
    await js("document.querySelector('#accept').click(); document.querySelector('#save').click()");
    await until("return document.querySelector('#notes').textContent.includes('已确认入账')");
    const { ledger, context } = localBook(book);
    assert.equal((await ledger.history(context)).versions.length, 1);
  }
);
