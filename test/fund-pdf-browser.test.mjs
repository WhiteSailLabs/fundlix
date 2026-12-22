import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { localBook, openFundPdfReview } from '../src/portfolio-ledger/fund-pdf-host.mts';
import { statement } from './fixtures/fund-statement.mjs';

import { hasBrowser, openSystemChrome } from './fixtures/system-chrome.mjs';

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
    t.after(async () => {
      app.close();
      await rm(dir, { recursive: true, force: true });
    });
    const { command, js, until } = await openSystemChrome(t);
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
