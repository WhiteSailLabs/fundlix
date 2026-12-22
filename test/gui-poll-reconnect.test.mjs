import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { startLocalGui } from '../src/gui-host/server.mts';
import { createConversation } from '../src/conversation/service.mts';
import { hasBrowser, openSystemChrome } from './fixtures/system-chrome.mjs';

const gui = await readFile(new URL('../dist/browser/gui.mjs', import.meta.url), 'utf8');
test('three failed reads pause; manual and online recovery coalesce and never retry an old selection', async () => {
  const state = {
    detail: { messages: [{ working: true }] },
    conversation: 'first',
    selection: 1,
    failures: 0,
    pollRecovery: 'idle'
  };
  let timer,
    reads = 0,
    complete;
  const context = {
    state,
    controls() {},
    clearTimeout() {
      timer = undefined;
    },
    setTimeout(fn) {
      timer = fn;
    },
    async refresh() {
      ++reads;
      if (reads <= 3) throw Error('offline');
      await new Promise((_, reject) => {
        complete = reject;
      });
    }
  };
  runInNewContext(
    gui.slice(gui.indexOf('function scheduleRefresh()'), gui.indexOf('async function refresh()')),
    context
  );
  context.scheduleRefresh();
  for (let n = 0; n < 3; n++) {
    assert.equal(typeof timer, 'function');
    const run = timer;
    timer = undefined;
    run();
    await delay(0);
  }
  assert.equal(reads, 3);
  assert.equal(timer, undefined);
  assert.equal(state.pollRecovery, 'paused');
  const wait = context.retryPausedPoll();
  await context.retryPausedPoll();
  assert.equal(reads, 4);
  assert.equal(state.pollRecovery, 'retrying');
  complete(Error('offline'));
  await wait;
  assert.equal(state.pollRecovery, 'paused');
  assert.equal(timer, undefined);
  const stale = context.retryPausedPoll();
  state.selection++;
  state.conversation = 'second';
  state.pollRecovery = 'idle';
  state.failures = 0;
  complete(Error('old read failed'));
  await stale;
  assert.equal(state.pollRecovery, 'idle');
  assert.equal(state.failures, 0);
  assert.equal(timer, undefined);
  await context.retryPausedPoll();
  assert.equal(reads, 5);
});

test('a newer successful read cannot inherit the failure count of an older poll', async () => {
  let timer;
  const requests = [];
  const state = {
    conversation: 'same',
    selection: 1,
    refreshSequence: 0,
    appliedRefresh: 0,
    detail: { messages: [{ id: 'original', working: true }] },
    failures: 2,
    pollRecovery: 'idle',
    stopping: new Map(),
    progress: new Map()
  };
  const context = {
    state,
    activeWorkspace: () => ({ conversations: [] }),
    setTimeout(fn) {
      return (timer = fn);
    },
    clearTimeout() {
      timer = undefined;
    },
    controls() {},
    render() {},
    api(_path, body) {
      assert.equal(body, undefined);
      return new Promise((resolve, reject) => requests.push({ resolve, reject }));
    }
  };
  runInNewContext(
    gui.slice(gui.indexOf('function scheduleRefresh()'), gui.indexOf('function conversationHash(')),
    context
  );
  context.scheduleRefresh();
  timer();
  const newer = context.refresh();
  assert.equal(requests.length, 2);
  // Both reads settle in one turn: the old refresh rejects, the new one updates the page,
  // then the old poll's outer catch runs. It must not debit the new poll's retry budget.
  requests[0].reject(Error('stale response'));
  requests[1].resolve({ id: 'same', messages: [{ id: 'original', working: false }] });
  await newer;
  await delay(0);
  assert.equal(state.pollRecovery, 'idle');
  assert.equal(state.failures, 0);
  assert.equal(state.appliedRefresh, 2);
  assert.equal(timer, undefined);
});

test(
  'installed Chrome reconnects a paused conversation by reading it once without resending the turn',
  {
    skip: hasBrowser ? false : 'System Chrome and matching ChromeDriver are not available',
    timeout: 40_000
  },
  async (t) => {
    await mkdir('test-output', { recursive: true });
    const projectDir = await mkdtemp(resolve('test-output/gui-reconnect-'));
    const app = await startLocalGui({
      projectDir,
      env: {},
      fetchImpl() {
        assert.fail('No provider request is permitted');
      }
    });
    t.after(async () => {
      await app.close();
      await rm(projectDir, { recursive: true, force: true });
    });
    const workspace = await (await fetch(app.origin + '/api/workspace')).json();
    assert.equal(workspace.mode, 'offline-demo');
    const id = 'synthetic-reconnect';
    await createConversation({ projectDir, conversationId: id });
    const { command, js, until } = await openSystemChrome(t);
    // Only the working-turn response is synthetic. Network disconnection and the online notification
    // use Chrome's network emulator and the application performs its normal fetch on restoration.
    const setup = `const nativeFetch=window.fetch.bind(window);window.receipt={gets:0,writes:0,done:false};
    window.fetch=async function(input, options){
      const path=new URL(input,location.href).pathname;
      const method=options?.method??'GET';
      if(method!=='GET'){window.receipt.writes++;throw Error('unexpected write');}
      if(path!=='/api/conversations/synthetic-reconnect')return nativeFetch(input,options);
      window.receipt.gets++;
      const response=await nativeFetch(input,options);
      if(!response.ok)return response;
      const data=await response.json(); const done=window.receipt.done;
      data.messages=[{id:'turn-a',phase:null,working:!done,status:done?'completed':'active',question:'保留原消息',...(done?{output:{answer:'已读回原任务'}}:{})}];
      return new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
    }`;
    const cdp = (cmd, params) => command('/goog/cdp/execute', { cmd, params });
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: setup });
    await command('/url', { url: app.origin + '/#' + id });
    await until("return document.querySelector('#transcript').textContent.includes('保留原消息')");
    const network = (offline) =>
      cdp('Network.emulateNetworkConditions', {
        offline,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1
      });
    await cdp('Network.enable', {});
    await network(true);
    await until(
      "return !document.querySelector('#conversation-state').hidden && !document.querySelector('#conversation-retry').hidden && document.querySelector('#conversation-retry').textContent==='重新查询状态'"
    );
    const paused = await js('return receipt.gets');
    assert.equal(
      await js("return document.querySelector('#transcript').textContent.includes('保留原消息')"),
      true
    );
    await delay(650);
    assert.equal(await js('return receipt.gets'), paused);
    await js("document.querySelector('#conversation-retry').click()");
    await until("return !document.querySelector('#conversation-retry').disabled");
    assert.equal(await js('return receipt.gets'), paused + 1);
    await js('receipt.done=true');
    await network(false);
    await until(
      "return document.querySelector('#transcript').textContent.includes('已读回原任务') && document.querySelector('#conversation-state').hidden"
    );
    await delay(650);
    assert.deepEqual(await js('return [receipt.gets,receipt.writes,location.hash]'), [
      paused + 2,
      0,
      '#' + id
    ]);
  }
);
