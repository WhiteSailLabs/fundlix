import test from 'node:test';
import assert from 'node:assert/strict';
import { launchOwnerWorkspacePreview } from '../scripts/acceptance/preview-owner-workspace.mjs';

test('loopback preview fixture can start without PostgreSQL or external credentials', async (t) => {
  const app = await launchOwnerWorkspacePreview();
  t.after(() => app.close());
  const send = (path, options = {}) => fetch(app.origin + path, options);
  assert.equal((await send('/api/workspace')).status, 403);
  assert.equal((await send('/account/login')).status, 200);
  assert.equal((await send('/account/login.mjs')).status, 200);
  assert.equal((await send('/account/login.css')).status, 200);
  const login = (password) =>
    send('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: app.signIn.email, password })
    });
  assert.equal((await login('wrong synthetic password')).status, 401);
  const signedIn = await login(app.signIn.password);
  assert.equal(signedIn.status, 200);
  const cookie = signedIn.headers.get('set-cookie').split(';')[0];
  const options = { headers: { cookie } };
  const workspace = await (await send('/api/workspace', options)).json();
  assert.equal(workspace.capabilities.includes('daily-watch'), true);
  const schedules = await (await send('/api/schedule-management', options)).json();
  assert.equal(schedules.items[0].state, 'enabled');
  assert.equal(schedules.items[0].latest, null);
  assert.equal(schedules.items[1].state, 'paused');
  assert.equal(schedules.items[1].latest.state, 'completed');
  const watch = await (await send('/api/daily-watch', options)).json();
  assert.equal(watch.emailAvailable, false);
  assert.equal(watch.digest.available, false);
  const scoped = {
    headers: { cookie, 'x-owner-timeline-workspace': workspace.usageScope }
  };
  assert.equal((await send('/api/owner/memories', options)).status, 412);
  assert.equal(
    (
      await send('/api/owner/memories', {
        headers: { cookie, 'x-owner-timeline-workspace': 'foreign-fixture-scope' }
      })
    ).status,
    412
  );
  const memoryResponse = await send('/api/owner/memories', scoped);
  assert.equal(memoryResponse.status, 200);
  assert.equal((await memoryResponse.json()).memories.length, 2);
  app.setMemoryUnavailable(true);
  assert.equal((await send('/api/owner/memories', scoped)).status, 503);
  app.setScheduleUnavailable(true);
  assert.equal((await send('/api/schedule-management', options)).status, 503);
  app.setDataAvailable(false);
  assert.equal(
    Object.hasOwn(await (await send('/api/workspace', options)).json(), 'usageScope'),
    false
  );
  assert.equal(
    (
      await send('/api/owner/data/query', {
        method: 'POST',
        headers: { cookie },
        body: '{}'
      })
    ).status,
    403
  );
  assert.deepEqual(app.dataRequests, []);
  app.setMemoryUnavailable(false);
  assert.equal((await send('/api/owner/memories', scoped)).status, 412);
  assert.equal((await send('/api/owner/memories', options)).status, 200);
});

test(
  'split owner workspace uses real routes and fits both phone and desktop screens',
  {
    skip: !process.env.GUI_OWNER_PREVIEW_PUPPETEER
  },
  async (t) => {
    const { launch } = await import(process.env.GUI_OWNER_PREVIEW_PUPPETEER);
    const app = await launchOwnerWorkspacePreview();
    t.after(() => app.close());
    const browser = await launch({
      executablePath: process.env.GUI_OWNER_PREVIEW_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    const page = await browser.newPage(),
      faults = [];
    page.on('pageerror', (err) => faults.push(err.message));
    page.setDefaultTimeout(5000);
    const visiblePrimary = (selector) =>
      page.$eval(selector, (node) => {
        const r = node.getBoundingClientRect();
        return (
          r.height >= 44 &&
          r.right <= window.innerWidth &&
          r.left >= 0 &&
          r.bottom < window.innerHeight
        );
      });
    const pick = async (key) => {
      assert.ok(await visiblePrimary(key));
      await page.click(key);
    };
    const waitText = async (selector, text) => {
      try {
        await page.waitForFunction(
          (target, needle) => document.querySelector(target)?.textContent.includes(needle),
          {},
          selector,
          text
        );
      } catch (error) {
        const actual = await page.$eval(selector, (node) => node.textContent).catch(() => null);
        throw new Error(
          `Expected ${selector} to include ${JSON.stringify(text)}; got ${JSON.stringify(actual)}`,
          { cause: error }
        );
      }
    };
    assert.equal((await fetch(app.origin + '/api/workspace')).status, 403);
    const viewportFits = async (label) => {
      assert.ok(
        await page.evaluate(() => {
          if (document.documentElement.scrollWidth > innerWidth + 1) return false;
          return [
            ...document.querySelectorAll(
              '#reading-pane, #owner-memory-page, #schedule-management-pane'
            )
          ]
            .filter((node) => node.getClientRects().length && node.clientWidth > 0)
            .every((node) => node.scrollWidth <= node.clientWidth + 1);
        }),
        label + ' overflows the viewport'
      );
    };
    for (const width of [390, 1440, 320]) {
      await page.setViewport({ width, height: width < 600 ? 844 : 990, isMobile: width < 600 });
      // Actual account page and browser module, but ephemeral, loopback-only
      // credentials. A rejected attempt must not reveal or grant a session.
      await page.goto(app.origin + '/account/login');
      if (width !== 390) {
        await page.waitForSelector('#logout', { visible: true });
        await page.click('#logout');
      }
      await page.waitForSelector('#login button', { visible: true });
      await viewportFits('login at ' + width);
      assert.equal(await page.title(), 'Fundlix · 工作台登录');
      assert.equal(
        await page.$eval('.login-card', (node) => getComputedStyle(node).borderTopLeftRadius),
        '16px'
      );
      for (const control of ['#email', '#password', '#login button']) {
        assert.ok(await visiblePrimary(control), 'login control must be visible and at least 44px');
      }
      await page.type('#email', app.signIn.email);
      await page.type('#password', 'incorrect fixture password');
      await page.click('#login button');
      await waitText('#status', '操作未完成');
      await page.waitForFunction(() => document.querySelector('#password').value === '');
      assert.equal(await page.$eval('#session', (node) => node.hidden), true);
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({ path: `test-output/owner-workspace-a-${width}-login-error.png` });
      await page.type('#password', app.signIn.password);
      await page.click('#login button');
      await page.waitForSelector('#session a', { visible: true });
      await page.click('#session a');
      await page.waitForSelector('#owner-memory-link:not([hidden])');
      await viewportFits('workspace at ' + width);
      assert.equal(await page.$('#home-recommendations'), null);
      await page.waitForSelector('#owner-memory-link:not([hidden])');
      await pick('#owner-memory-link');
      await waitText('#owner-memory-page [role="status"]', '共 2 条');
      assert.equal(await visiblePrimary('[data-memory="add"]'), true);
      await viewportFits('memory at ' + width);
      await waitText('[data-memory="overview"]', '已启用 1 条');
      app.setMemoryUnavailable(true);
      await page.click('[data-memory="refresh"]');
      await waitText('#owner-memory-page [role="status"]', '暂时读不到');
      await waitText('[data-memory="overview"]', '上次读取');
      assert.equal((await page.$$('[data-memory="list"] li')).length, 2);
      assert.equal(await page.$eval('[data-memory="empty"]', (node) => node.hidden), true);
      app.setMemoryUnavailable(false);
      await page.click('[data-memory="refresh"]');
      await waitText('#owner-memory-page [role="status"]', '共 2 条');
      assert.equal(
        await page.$eval('[data-memory="back"]', (node) => node.textContent),
        '返回工作台'
      );
      assert.match(
        await page.$eval('#owner-memory-page p', (node) => node.textContent),
        /停用后不参与检索/
      );
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({ path: `test-output/owner-workspace-a-${width}-memory.png` });
      await pick('#schedule-management-link');
      await waitText('#schedule-management-pane', '每个工作日关注黄金与纳指');
      assert.equal(await page.$eval('#owner-memory-page', (node) => node.hidden), true);
      assert.equal(await visiblePrimary('.workspace-page-primary'), true);
      assert.equal(
        await page.$eval('.schedule-management-state', (node) => node.textContent),
        '已启用'
      );
      await viewportFits('schedule at ' + width);
      const scheduleRows = await page.$$eval('.schedule-management-row', (rows) =>
        rows.map((row) => row.innerText)
      );
      assert.match(scheduleRows[0], /已启用/);
      assert.match(scheduleRows[0], /还没有执行记录/);
      assert.match(scheduleRows[1], /已暂停/);
      assert.match(scheduleRows[1], /2026-12-09.*已完成/);
      const badges = await page.$$eval('.schedule-management-state', (nodes) =>
        nodes.slice(0, 2).map((node) => ({
          tone: node.dataset.tone,
          color: getComputedStyle(node).backgroundColor
        }))
      );
      assert.equal(badges[0].tone, 'positive');
      assert.equal(badges[1].tone, 'neutral');
      assert.notEqual(badges[0].color, badges[1].color, 'pause must not look like enabled');
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({ path: `test-output/owner-workspace-a-${width}-schedule.png` });
      // A data-only catalog must stay visible without a chat skill, and a
      // fixture response must never trigger a model or write into a conversation.
      await page.click('#schedule-management-pane > button');
      await page.click('#chart-skill-picker > summary');
      await page.click('#owner-direct-data-toggle');
      await page.waitForSelector('#owner-direct-data select', { visible: true });
      assert.equal(await page.$eval('#chat-tool-choice', (node) => node.hidden), true);
      const requestCount = app.dataRequests.length;
      await page.$eval('#owner-direct-data input[data-field=on]', (node) => {
        node.value = '2026-12-09';
        node.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const resultVisible = async (selector) =>
        page.$eval(selector, (node) => {
          const panel = node.closest('.tool-catalog');
          const box = node.getBoundingClientRect();
          const visible = panel.getBoundingClientRect();
          const top = visible.top + panel.clientTop;
          const bottom = top + panel.clientHeight;
          return (
            box.top >= Math.max(top, 0) - 1 &&
            box.bottom <= Math.min(bottom, innerHeight) + 1 &&
            box.left >= 0 &&
            box.right <= innerWidth + 1 &&
            box.height > 0
          );
        });
      await page.click('#owner-direct-data button');
      await waitText('.direct-data-result', '1.234 %');
      assert.ok(
        await resultVisible('.direct-data-status'),
        'status is actually visible at ' + width
      );
      assert.ok(await resultVisible('.direct-data-value'), 'value is actually visible at ' + width);
      assert.deepEqual(app.dataRequests.slice(requestCount), [
        { handle: 'sofr', on: '2026-12-09' }
      ]);
      await viewportFits('data tools at ' + width);
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({ path: `test-output/owner-workspace-a-${width}-data.png` });
      await page.$eval('#owner-direct-data input[data-field=on]', (node) => {
        node.value = '2026-12-08';
        node.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await page.click('#owner-direct-data button');
      await waitText('.direct-data-result', '请检查日期');
      assert.ok(
        await resultVisible('.direct-data-result'),
        'error is actually visible at ' + width
      );
      assert.deepEqual(app.dataRequests.slice(requestCount), [
        { handle: 'sofr', on: '2026-12-09' },
        { handle: 'sofr', on: '2026-12-08' }
      ]);
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({ path: `test-output/owner-workspace-a-${width}-data-error.png` });
      app.setDataAvailable(false);
      await page.reload();
      await page.waitForFunction(() => !document.getElementById('owner-memory-link').hidden);
      assert.equal(await page.$eval('#chart-skill-picker', (node) => node.hidden), true);
      assert.equal(app.dataRequests.length, requestCount + 2);
      app.setDataAvailable(true);
      await page.reload();
      await page.waitForSelector('#owner-memory-link:not([hidden])');
      if (width !== 390) continue;
      await pick('#schedule-management-link');
      await waitText('#schedule-management-pane', '每个工作日关注黄金与纳指');
      app.setScheduleUnavailable(true);
      await page.click('#schedule-management-pane > button');
      await pick('#schedule-management-link');
      await waitText('#schedule-management-pane [role="status"]', '暂时读不到定时任务');
      assert.doesNotMatch(
        await page.$eval('#schedule-management-pane', (node) => node.textContent),
        /还没有定时任务/
      );
      app.setScheduleUnavailable(false);
      await page.$eval('#schedule-management-pane', (node) =>
        [...node.querySelectorAll('button')].find((x) => x.textContent === '重新加载').click()
      );
      await waitText('#schedule-management-pane', '每个工作日关注黄金与纳指');
      await page.click('.workspace-page-primary');
      await page.waitForFunction(() => !document.getElementById('daily-save').disabled);
      await page.type('#daily-question', '合成新任务：用原文核查公告');
      await page.$eval('#daily-time', (item) => {
        item.value = '13:30';
      });
      await page.click('#daily-save');
      await waitText('#schedule-action-notice', '定时任务已保存');
      await waitText('#schedule-management-pane', '合成新任务');
      await pick('#owner-memory-link');
      await page.waitForFunction(() => !document.querySelector('[data-memory="add"]').disabled);
      await page.click('[data-memory="add"]');
      await page.type('#owner-memory-body', '合成新增记忆');
      await page.click('[data-memory="save"]');
      await waitText('[data-memory="list"]', '合成新增记忆');
      page.once('dialog', (dialog) => dialog.accept());
      await page.click('[data-memory="list"] li:first-child button:last-child');
      await waitText('#owner-memory-page [role="status"]', '已删除');
    }
    assert.deepEqual(faults, []);
  }
);
