import test from 'node:test';
import assert from 'node:assert/strict';
import { launchOwnerWorkspacePreview } from '../scripts/acceptance/preview-owner-workspace.mjs';

const driver = process.env.GUI_MEMORY_PLAYWRIGHT;
for (const width of [390, 1280]) {
  test('owner import in the real Workspace at ' + width + 'px', { skip: !driver }, async (t) => {
    const { chromium } = await import(driver);
    const app = await launchOwnerWorkspacePreview(0, { memoryOnly: true });
    t.after(() => app.close());
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width, height: 840 },
      permissions: ['clipboard-read', 'clipboard-write']
    });
    page.setDefaultTimeout(6000);
    const errors = [],
      requests = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (route) => {
      const req = route.request();
      if (new URL(req.url()).origin !== app.origin) return route.abort();
      if (req.url().endsWith('/api/owner/memories/import')) requests.push(req.postDataJSON());
      return route.continue();
    });
    const widget = (name) => page.locator('[data-import="' + name + '"]');
    const list = page.locator('[data-memory="list"] li');
    const status = page.locator('[data-memory="status"]');
    async function open() {
      await page.locator('#owner-memory-link:not([hidden])').waitFor({ state: 'attached' });
      if (!(await page.locator('#owner-memory-link').isVisible()))
        await page.click('#history-toggle');
      await page.click('#owner-memory-link');
      await widget('launch').waitFor();
    }
    await page.goto(app.origin + '/preview/sign-in');
    await open();
    assert.equal(await list.count(), 2);
    await widget('launch').click();
    assert.match(await widget('intent').inputValue(), /提取提示词/);
    assert.equal(requests.length, 0);
    await widget('intent').fill('请生成迁移请求');
    await widget('send').click();
    await widget('copy').click();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      await widget('prompt').inputValue()
    );
    assert.deepEqual(requests[0], {
      action: 'memory_import.generate_prompt',
      intent: '请生成迁移请求',
      scopes: ['investment', 'communication']
    });
    await widget('source').selectOption('Claude');
    await widget('paste').fill('答复先给结论。\n推断：整体保守\n密码 ABCDEF\n长期关注指数基金');
    await widget('preview').click();
    await widget('save').waitFor();
    assert.equal(requests[1].assistant, 'Claude');
    assert.doesNotMatch(requests[1].paste, /ABCDEF/);
    assert.equal(await list.count(), 2);
    assert.match(await widget('result').innerText(), /尚未保存/);
    assert.equal(await widget('cards').locator('input').count(), 2);
    assert.equal(
      await page.locator('#reading-pane').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      true
    );
    await widget('cards').locator('textarea').first().fill('答复先给结论，再举例');
    assert.equal(await widget('save').isVisible(), false);
    await widget('preview').click();
    await widget('save').waitFor();
    await widget('cards').locator('input').last().uncheck();
    await widget('save').click();
    await widget('undo').locator('button').waitFor();
    assert.deepEqual(requests[3].selected, [0]);
    assert.match(await status.innerText(), /已保存 1 条，仍需确认 1 条，未保存 0 条，已跳过 1 条/);
    assert.doesNotMatch(await status.innerText(), /指数基金|整体保守/);
    await page.reload();
    await open();
    assert.equal(await list.count(), 3);
    assert.match(await list.first().innerText(), /答复先给结论，再举例/);
    page.once('dialog', (dialog) => dialog.accept());
    await widget('undo').locator('button').click();
    await status.filter({ hasText: '已撤销 1 条' }).waitFor();
    assert.equal(await list.count(), 2);
    await widget('launch').click();
    await widget('send').click();
    await widget('paste').fill(
      [
        '**推断**',
        '### 投资',
        '- 整体偏保守',
        '**明确**',
        '- 仅这笔备用金适合激进投资',
        '- 仅这笔备用金偏稳健',
        '- 原话日期 2026年12月：备用金明年9月到期（原话时间 2027-01）'
      ].join('\n')
    );
    await widget('preview').click();
    await widget('result').filter({ hasText: '已生成 4 项，尚未保存' }).waitFor();
    assert.deepEqual(
      await widget('cards').locator('legend').allTextContents(),
      Array(4).fill('需要确认')
    );
    assert.equal(await widget('cards').locator('input').count(), 0);
    assert.equal(await widget('save').isVisible(), false);
    assert.equal(await list.count(), 2);
    assert.equal(requests.filter((r) => r.action === 'memory_import.confirm').length, 1);
    assert.deepEqual(errors, []);
  });
}
