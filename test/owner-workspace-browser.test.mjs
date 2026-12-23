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
      if (width !== 390)
        assert.equal(await page.evaluate(() => document.activeElement.id), 'email');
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
      await waitText('#status', '请核对账号邮箱和密码');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'password');
      assert.equal(await page.$eval('#email', (node) => node.value), app.signIn.email);
      await page.waitForFunction(() => document.querySelector('#password').value === '');
      assert.equal(await page.$eval('#session', (node) => node.hidden), true);
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({ path: `test-output/owner-workspace-a-${width}-login-error.png` });
      if (width === 390) {
        // A broken connection is not a credential rejection; no automatic retry.
        await page.setOfflineMode(true);
        try {
          await page.type('#password', 'synthetic-offline-attempt');
          await page.click('#login button');
          await waitText('#status', '请检查网络后刷新页面');
          assert.equal(await page.$eval('#session', (node) => node.hidden), true);
          assert.doesNotMatch(
            await page.$eval('#status', (node) => node.textContent),
            /密码|TypeError|fetch/i
          );
        } finally {
          await page.setOfflineMode(false);
        }
      }
      await page.type('#password', app.signIn.password);
      await page.click('#login button');
      await page.waitForSelector('#session a', { visible: true });
      assert.ok(await page.$eval('#session a', (node) => node === document.activeElement));
      await page.click('#session a');
      await page.waitForSelector('#owner-memory-link:not([hidden])');
      await viewportFits('workspace at ' + width);
      const nav = await page.evaluate(() => {
        const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
        const brand = rect('.workbench-brand');
        const first = rect('#owner-memory-link');
        const last = rect('#schedule-management-link');
        const history = rect('#history-toggle');
        const evidence = rect('#evidence-toggle');
        return {
          brandWidth: brand.width,
          sideLabels: ['#history-toggle', '#evidence-toggle'].map((id) => {
            const label = document.querySelector(id + ' span');
            const text = label.getBoundingClientRect();
            const icon = rect(id + ' svg');
            const button = rect(id);
            return {
              text: label.textContent,
              fits:
                text.width > 0 &&
                text.height > 0 &&
                text.left >= button.left &&
                text.right <= button.right &&
                text.top >= button.top &&
                text.bottom <= button.bottom,
              belowIcon: text.top >= icon.bottom - 1,
              besideIcon: text.left >= icon.right - 1
            };
          }),
          controlsSeparated:
            history.right <= brand.left + 1 &&
            brand.right <= first.left + 1 &&
            first.right <= last.left + 1 &&
            last.right <= evidence.left + 1,
          minTarget: Math.min(
            ...[history, first, last, evidence].map((r) => Math.min(r.width, r.height))
          )
        };
      });
      assert.ok(
        nav.brandWidth >= 24 && nav.controlsSeparated,
        'identifiable, non-overlapping header at ' + width
      );
      assert.deepEqual(
        nav.sideLabels.map((label) => label.text),
        ['会话', '来源']
      );
      for (const label of nav.sideLabels)
        assert.ok(
          label.fits && (width <= 700 ? label.belowIcon : label.besideIcon),
          'legible in-place ' + label.text + ' label at ' + width
        );
      assert.ok(nav.minTarget >= 44, 'header touch target at ' + width);
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({ path: `test-output/owner-workspace-a-${width}-home.png` });
      assert.equal(await page.$('#home-recommendations'), null);
      const firstExample = '#question-examples button:first-child';
      await page.waitForSelector(firstExample, { visible: true });
      assert.ok(
        await visiblePrimary(firstExample),
        'phone and desktop can reach a concrete example'
      );
      const exampleWrites = [];
      const watchExample = (request) => {
        if (request.method() === 'POST') exampleWrites.push(request.url());
      };
      page.on('request', watchExample);
      try {
        const example = await page.$eval(firstExample + ' span', (node) => node.textContent);
        await page.focus(firstExample);
        await page.keyboard.press('Enter');
        await page.waitForFunction(
          (expected) => {
            const field = document.querySelector('#question');
            return document.activeElement === field && field.value === expected;
          },
          {},
          example
        );
        assert.equal(await page.$eval('#question-examples', (node) => node.hidden), true);
        await page.type('#question', '我想调整数字');
        // A stale activation must not overwrite the user's now-edited draft.
        await page.$eval('#question-examples button:last-child', (node) => node.click());
        assert.equal(await page.$eval('#question', (node) => node.value), example + '我想调整数字');
        await page.$eval('#question', (node) => {
          node.value = '';
          node.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await page.waitForSelector(firstExample, { visible: true });
        assert.deepEqual(
          exampleWrites,
          [],
          'prefilling an example must not send a model turn or create a conversation'
        );
      } finally {
        page.off('request', watchExample);
      }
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
      await viewportFits('schedule at ' + width);
      // Editing at 390px adds a real watch to this shared fixture. The next
      // viewport must still test the seeded tasks, not their old list indices.
      const rowsByTitle = new Map();
      for (const row of await page.$$('.schedule-management-row')) {
        const title = await row.$eval('h2', (heading) => heading.textContent);
        rowsByTitle.set(title, row);
      }
      const activeRow = rowsByTitle.get('每个工作日关注黄金与纳指的增量信息');
      const pausedRow = rowsByTitle.get('整理当日值得跟进的基金公告');
      const digestRow = rowsByTitle.get('邮件摘要');
      assert.ok(activeRow && pausedRow && digestRow, 'seeded tasks are present at ' + width);
      const rowText = (row) => row.evaluate((node) => node.innerText);
      const activeText = await rowText(activeRow);
      const pausedText = await rowText(pausedRow);
      const digestText = await rowText(digestRow);
      assert.match(activeText, /已启用/);
      assert.match(activeText, /09:00 · 北京时间/);
      assert.match(activeText, /还没有执行记录/);
      assert.match(pausedText, /已暂停/);
      assert.match(pausedText, /2026-12-09.*已完成/);
      assert.match(digestText, /邮件摘要/);
      assert.match(digestText, /已暂停/);
      assert.match(digestText, /2026-12-09 · 邮件服务已接收，尚未核实送达/);
      assert.doesNotMatch(digestText, /已送达|等待更新/);
      // Scroll the actual receipt into view for the narrow-screen screenshot.
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1') {
        const receipt = await digestRow.$('.schedule-management-execution');
        await receipt.scrollIntoView();
        assert.ok(await receipt.isIntersectingViewport({ threshold: 1 }));
        await page.screenshot({
          path: `test-output/owner-workspace-a-${width}-digest-receipt.png`
        });
        await page.$eval('#reading-pane', (pane) => pane.scrollTo(0, 0));
      }
      const badgeOf = (row) =>
        row.$eval('.schedule-management-state', (node) => ({
          label: node.textContent,
          tone: node.dataset.tone,
          color: getComputedStyle(node).backgroundColor
        }));
      const badges = await Promise.all([badgeOf(activeRow), badgeOf(pausedRow)]);
      assert.equal(badges[0].label, '已启用');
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
      // A flaky settings read must not send the prompt to a model, save a task
      // or force a user to discard the schedule they just drafted in chat.
      await page.click('#schedule-management-pane > button');
      const question = '合成新任务：用原文核查公告';
      const draft = '设置定时任务：每天13:30 ' + question;
      let settingsReads = 0;
      const writes = [];
      const intercept = (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() === 'POST') writes.push(path);
        if (path === '/api/daily-watch' && request.method() === 'GET' && ++settingsReads === 1)
          return request.respond({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'SYNTHETIC_SETTINGS_FAILURE' })
          });
        return request.continue();
      };
      await page.setRequestInterception(true);
      page.on('request', intercept);
      try {
        await page.type('#question', draft);
        await page.click('#send');
        await waitText('#schedule-status', '未保存任何改动');
        assert.equal(await page.$eval('#schedule-form-slot', (node) => node.hidden), true);
        assert.equal(await page.$eval('#daily-save', (node) => node.disabled), true);
        assert.equal(await page.$eval('#question', (node) => node.value), draft);
        assert.ok(await visiblePrimary('#schedule-editor-retry'));
        assert.deepEqual(writes, []);
        await page.click('#schedule-editor-retry');
        await page.waitForFunction(() => !document.getElementById('daily-save').disabled);
        assert.equal(await page.$eval('#daily-question', (node) => node.value), question);
        assert.equal(await page.$eval('#daily-time', (node) => node.value), '13:30');
        assert.equal(await page.$eval('#schedule-editor-retry', (node) => node.hidden), true);
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'daily-question');
        assert.equal(settingsReads, 2);
        assert.deepEqual(writes, []);
      } finally {
        await page.setRequestInterception(false);
        page.off('request', intercept);
      }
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

test('first-use fixtures return authoritative empty lists only after service recovery', async (t) => {
  const app = await launchOwnerWorkspacePreview(0, { firstUse: true });
  t.after(() => app.close());
  const signedIn = await fetch(app.origin + '/preview/sign-in', { redirect: 'manual' });
  const cookie = signedIn.headers.get('set-cookie').split(';')[0];
  const options = { headers: { cookie } };
  const ws = await (await fetch(app.origin + '/api/workspace', options)).json();
  const scoped = { headers: { cookie, 'x-owner-timeline-workspace': ws.usageScope } };
  const memory = () => fetch(app.origin + '/api/owner/memories', scoped);
  const schedules = () => fetch(app.origin + '/api/schedule-management', options);
  app.setMemoryUnavailable(true);
  app.setScheduleUnavailable(true);
  assert.equal((await memory()).status, 503);
  assert.equal((await schedules()).status, 503);
  app.setMemoryUnavailable(false);
  app.setScheduleUnavailable(false);
  assert.deepEqual((await (await memory()).json()).memories, []);
  assert.deepEqual((await (await schedules()).json()).items, []);
  assert.deepEqual(app.dataRequests, []);
});

test(
  'first-use owner workspace never presents a failed initial read as an empty list',
  { skip: !process.env.GUI_OWNER_PREVIEW_PUPPETEER },
  async (t) => {
    const { launch } = await import(process.env.GUI_OWNER_PREVIEW_PUPPETEER);
    const app = await launchOwnerWorkspacePreview(0, { firstUse: true });
    t.after(() => app.close());
    const browser = await launch({
      executablePath: process.env.GUI_OWNER_PREVIEW_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const faults = [];
    page.on('pageerror', (error) => faults.push(error.message));
    page.setDefaultTimeout(5000);
    const waitText = async (selector, text) => {
      await page.waitForFunction(
        (target, needle) => document.querySelector(target)?.textContent.includes(needle),
        {},
        selector,
        text
      );
    };
    const check = async (root, control, label) => {
      assert.ok(
        await page.$eval(
          root,
          (node) =>
            node.getClientRects().length > 0 &&
            node.scrollWidth <= node.clientWidth + 1 &&
            document.documentElement.scrollWidth <= innerWidth + 1
        ),
        label + ' must fit without horizontal overflow'
      );
      assert.ok(
        await page.$eval(control, (node) => {
          const bounds = node.getBoundingClientRect();
          return (
            !node.disabled &&
            bounds.height >= 44 &&
            bounds.width > 0 &&
            bounds.left >= 0 &&
            bounds.right <= innerWidth + 1 &&
            bounds.top >= 0 &&
            bounds.bottom <= innerHeight + 1
          );
        }),
        label + ' retry or primary action must be visible and usable'
      );
    };
    const shot = async (width, state) => {
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({
          path: `test-output/owner-workspace-a-${width}-first-use-${state}.png`
        });
    };
    for (const width of [390, 1440, 320]) {
      app.setMemoryUnavailable(true);
      app.setScheduleUnavailable(true);
      await page.setViewport({ width, height: width < 600 ? 844 : 990, isMobile: width < 600 });
      await page.goto(app.origin + '/preview/sign-in');
      await page.waitForSelector('#owner-memory-link:not([hidden])', { visible: true });
      await page.click('#owner-memory-link');
      const memoryStatus = '#owner-memory-page [data-memory="status"]';
      await waitText(memoryStatus, '暂时读不到记忆列表');
      assert.equal(await page.$eval('[data-memory="empty"]', (node) => node.hidden), true);
      assert.equal((await page.$$('[data-memory="list"] li')).length, 0);
      await check('#owner-memory-page', '[data-memory="refresh"]', 'memory error at ' + width);
      await shot(width, 'memory-error');
      app.setMemoryUnavailable(false);
      await page.click('[data-memory="refresh"]');
      await waitText(memoryStatus, '还没有保存的记忆');
      assert.equal(await page.$eval('[data-memory="empty"]', (node) => node.hidden), false);
      assert.equal((await page.$$('[data-memory="list"] li')).length, 0);
      await check('#owner-memory-page', '[data-memory="add"]', 'empty memory at ' + width);
      await shot(width, 'memory-empty');
      await page.click('#schedule-management-link');
      const schedulePane = '#schedule-management-pane';
      const scheduleStatus = schedulePane + ' [role="status"]';
      const retry = schedulePane + ' > button:not(.workspace-page-back):not([hidden])';
      await waitText(scheduleStatus, '暂时读不到定时任务');
      assert.equal(await page.$eval('.schedule-management-empty', (node) => node.hidden), true);
      assert.doesNotMatch(
        await page.$eval(scheduleStatus, (node) => node.textContent),
        /还没有定时任务/
      );
      assert.equal((await page.$$('.schedule-management-row')).length, 0);
      await check(schedulePane, retry, 'schedule error at ' + width);
      assert.equal(await page.$eval(retry, (node) => node.textContent), '重新加载');
      await shot(width, 'schedule-error');
      app.setScheduleUnavailable(false);
      await page.click(retry);
      await waitText(scheduleStatus, '还没有定时任务');
      const guidance = await page.$eval('.schedule-management-empty', (node) => ({
        hidden: node.hidden,
        text: node.textContent,
        bounds: node.getBoundingClientRect().toJSON()
      }));
      assert.equal(guidance.hidden, false);
      assert.match(guidance.text, /09:00.*黄金与纳指.*18:00.*基金重要公告/);
      assert.match(guidance.text, /新建不代表已经执行/);
      assert.ok(guidance.bounds.x >= 0 && guidance.bounds.right <= width + 1);
      assert.ok(guidance.bounds.top >= 0 && guidance.bounds.bottom <= (width < 600 ? 844 : 990));
      assert.equal(await page.$(retry), null);
      assert.equal((await page.$$('.schedule-management-row')).length, 0);
      await check(schedulePane, '.workspace-page-primary', 'empty schedule at ' + width);
      await shot(width, 'schedule-empty');
    }
    assert.deepEqual(app.dataRequests, []);
    assert.deepEqual(faults, []);
  }
);

test(
  'a temporary initial workspace read can be retried without reloading or submitting',
  { skip: !process.env.GUI_OWNER_PREVIEW_PUPPETEER },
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
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, isMobile: true });
    page.setDefaultTimeout(5000);
    const writes = [];
    const faults = [];
    page.on('pageerror', (error) => faults.push(error.message));
    let reads = 0;
    let deny = false;
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() !== 'GET') writes.push([request.method(), path]);
      if (path === '/api/workspace' && request.method() === 'GET') {
        reads++;
        if (deny || reads === 1)
          return request.respond({
            status: deny ? 403 : 503,
            contentType: 'text/plain',
            body: 'synthetic fixture'
          });
      }
      return request.continue();
    });
    await page.goto(app.origin + '/preview/sign-in');
    const retry = await page.waitForSelector('#workspace-entry-retry', { visible: true });
    assert.deepEqual(
      await page.evaluate(() => ({
        status: document.querySelector('#workspace-entry-status').textContent,
        sendDisabled: document.querySelector('#send').disabled,
        questionDisabled: document.querySelector('#question').disabled,
        introHidden: document.querySelector('#intro').hidden
      })),
      {
        status: '暂时无法连接工作台。可以重新连接，不会发送问题。',
        sendDisabled: true,
        questionDisabled: true,
        introHidden: true
      }
    );
    assert.equal(reads, 1);
    let navigations = 0;
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) navigations++;
    });
    await retry.click();
    await page.waitForSelector('#owner-memory-link', { visible: true });
    assert.deepEqual(
      await page.evaluate(() => ({
        retryHidden: document.querySelector('#workspace-entry-state').hidden,
        sendDisabled: document.querySelector('#send').disabled,
        questionDisabled: document.querySelector('#question').disabled,
        title: document.querySelector('#mode-heading').textContent,
        introHidden: document.querySelector('#intro').hidden
      })),
      {
        retryHidden: true,
        sendDisabled: false,
        questionDisabled: false,
        title: '今天想了解什么？',
        introHidden: false
      }
    );
    assert.equal(reads, 2);
    assert.equal(navigations, 0);
    deny = true;
    await page.goto(app.origin);
    await page.waitForFunction(() =>
      document.querySelector('#workspace-entry-status').textContent.includes('工作区权限')
    );
    assert.equal(await page.$eval('#send', (node) => node.disabled), true);
    assert.equal(await page.$eval('#workspace-entry-retry', (node) => node.hidden), true);
    assert.equal(reads, 3);
    assert.deepEqual(writes, []);
    assert.deepEqual(faults, []);
  }
);
