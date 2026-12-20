import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import pg from 'pg';
import { createOwnerMemoryStore } from '../src/owner-memory/pg.mts';
import { createOwnerMemoryHandler } from '../src/owner-memory/http.mts';
import { postgresMemoryImport } from '../src/owner-memory/import-postgres.mts';
import { startLocalGui } from '../src/gui-host/server.mts';
import { prepareGuiLiveConfig } from '../src/gui-host/live-config.mts';
import { createResearchProject } from '../src/research-project/project.mts';
import {
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';
import {
  OPENAI_RESPONSES_MODEL,
  OPENAI_RESPONSES_ENDPOINT
} from '../src/providers/openai-responses.mts';

const url = process.env.OPEN_ETF_OWNER_MEMORY_TEST_PG_URL;
test(
  'pgvector: only confirmed imports reach a new admitted question; cold undo restores unknown',
  { skip: !url },
  async (t) => {
    const address = new URL(url);
    assert.equal(address.hostname, '127.0.0.1');
    assert.match(address.pathname, /^\/owner_memory_[0-9a-f]{12}$/);
    const pool = new pg.Pool({ connectionString: url, max: 4 });
    t.after(() => pool.end());
    await mkdir('test-output', { recursive: true });
    const projectDir = await mkdtemp(resolve('test-output/owner-import-'));
    t.after(() => rm(projectDir, { recursive: true, force: true }));
    const env = {
      ETF_GUI_PROVIDER_KEY: 'synthetic-never-sent',
      ETF_OPENAI_API_KEY: 'synthetic-no-provider',
      ETF_GUI_CONCURRENT_ADMISSION: '1'
    };
    const liveConfig = {
      limits: { model: 4 },
      gateway: {
        provider: OPENCODE_GO_OWNER_PROVIDER,
        endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
        model: 'glm-5.3-flash',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      openAIBackup: { profile: 'owner-gpt-6-1-terra@1', maxOutputTokens: 4096, maxAttempts: 24 }
    };
    const config = prepareGuiLiveConfig(liveConfig, env).config;
    const { projectId: workspaceId } = await createResearchProject({
      directory: projectDir,
      config
    });
    const localEmbed = async (text) => {
      if (text.includes('故障样例')) throw Error('Fixture encoder error');
      return [1, 0, 0];
    };
    const model = { dimensions: 3, embeddingSpace: 'import-fixture@1' };
    const store = createOwnerMemoryStore({
      db: pool,
      ...model,
      embed: async () => {
        throw Error('Unexpected external encoder');
      },
      captureEmbedLocal: localEmbed
    });
    const memoryImport = postgresMemoryImport({
      pool,
      ...model,
      localEmbed,
      chooseTool: async ({ tool }) => tool
    });
    const cookie = 'fixture=owner',
      memory = '/api/owner/memories/import';
    const question = '海棠备用金和我的另一笔钱，讨论前还需要确认什么？';
    const evidence = [];
    let gui;
    async function launch() {
      let handler;
      gui = await startLocalGui({
        projectDir,
        env,
        liveConfig,
        processRole: 'web',
        ownerMemoryManagement: {
          available: (req) => req.headers.cookie === cookie,
          handle: (request) => {
            handler ??= createOwnerMemoryHandler({
              trustedOrigin: gui.origin,
              resolveSession: (req) =>
                req.headers.get('cookie') === cookie
                  ? { role: 'owner', workspaceId, temporary: false }
                  : null,
              store,
              memoryImport
            });
            return handler(request);
          }
        },
        ownerMemoryRecall: {
          store,
          authorize: async (req) =>
            req.headers.cookie === cookie
              ? {
                  role: 'owner',
                  temporary: false,
                  workspaceId,
                  current: (route) => route.endpoint === OPENAI_RESPONSES_ENDPOINT
                }
              : null
        },
        async fetchImpl(target, opts) {
          if (opts.method === 'HEAD') return new Response(null, { status: 503 });
          assert.equal(target.href, OPENAI_RESPONSES_ENDPOINT);
          const wire = JSON.parse(opts.body);
          const items = wire.input
            .filter((m) => m.content?.includes('"type":"owner-memory-reference"'))
            .flatMap((m) => JSON.parse(m.content).items);
          evidence.push(items);
          const text =
            items.some((s) => s.includes('2027年9月学费') && s.includes('仅这一笔')) &&
            items.includes('答复先给结论')
              ? '先确认另一笔钱的用途。海棠备用金用于2027年9月学费，仅这一笔控制波动。'
              : '两笔钱的用途、期限和风险范围待确认。';
          return Response.json({
            object: 'response',
            model: OPENAI_RESPONSES_MODEL,
            status: 'completed',
            output: [
              {
                type: 'message',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text }]
              }
            ]
          });
        }
      });
    }
    await launch();
    t.after(() => gui.close());
    async function call(path, body) {
      const res = await fetch(gui.origin + path, {
        method: body ? 'POST' : 'GET',
        headers: { origin: gui.origin, cookie, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      assert.ok(res.ok, String(res.status) + ' ' + path);
      return res;
    }
    async function turn() {
      const path = '/api/conversations/' + (await (await call('/api/conversations', {})).json()).id;
      await call(path + '/messages', { messageId: 'ask', question });
      for (let n = 0; n < 250; n++) {
        const item = (await (await call(path)).json()).messages[0];
        assert.notEqual(item?.status, 'failed');
        if (item?.status === 'completed' && !item.working) {
          const original = path + '/messages/ask/body';
          return { original, body: (await (await call(original)).json()).body.text };
        }
        await wait(20);
      }
      assert.fail('synthetic turn timed out');
    }
    const invoke = async (data) => (await call(memory, data)).json();
    const first = await turn();
    const { ticket } = await invoke({
      action: 'memory_import.generate_prompt',
      scopes: ['investment', 'communication'],
      intent: '生成记忆提示词'
    });
    const paste =
      '海棠备用金用于2027年9月学费，仅这一笔要控制波动；答复先给结论。\n推断：整体保守\n投资故障样例\n余额 123456';
    const preview = { action: 'memory_import.preview', assistant: 'Claude', ticket, paste };
    const { batch, cards } = await invoke(preview);
    assert.deepEqual(
      cards.map((c) => c.status),
      ['add', 'add', 'review', 'add', 'skip']
    );
    assert.deepEqual(await store.list(workspaceId), []);
    assert.equal((await turn()).body, first.body);
    const confirm = { action: 'memory_import.confirm', batch, selected: [0, 1, 3] };
    const results = await Promise.all([invoke(confirm), invoke(confirm)]);
    assert.equal(results.filter((r) => r.replay).length, 1);
    assert.deepEqual(
      results.find((r) => r.items).items.map((i) => i.status),
      ['saved', 'saved', 'review', 'unsaved', 'skipped']
    );
    const saved = await store.list(workspaceId);
    assert.equal(saved.length, 2);
    assert.ok(
      saved.every(
        (r) => r.source.kind === 'import' && r.source.ref.startsWith('import:' + batch + ':')
      )
    );
    assert.deepEqual(await store.list(workspaceId + '-other'), []);
    await gui.close();
    await launch();
    const accepted = await turn();
    assert.match(accepted.body, /2027年9月学费/);
    const next = await invoke({
      action: 'memory_import.generate_prompt',
      scopes: ['investment', 'communication'],
      intent: '生成记忆提示词'
    });
    const revised = await invoke({
      ...preview,
      ticket: next.ticket,
      paste: '仅这笔海棠备用金适合激进投资。'
    });
    assert.equal(revised.cards[0].status, 'review');
    assert.match(revised.cards[0].existing, /仅这一笔要控制波动/);
    assert.deepEqual(await store.list(workspaceId), saved);
    const undo = await invoke({ action: 'memory_import.undo', batch });
    assert.equal(undo.removed.length, 2);
    await gui.close();
    await launch();
    assert.equal((await turn()).body, first.body);
    assert.equal((await (await call(accepted.original)).json()).body.text, accepted.body);
    assert.deepEqual(
      evidence.map((r) => r.length),
      [0, 0, 2, 0]
    );
    assert.doesNotMatch(JSON.stringify(evidence), /整体保守|故障样例|123456/);
    assert.deepEqual(await store.list(workspaceId), []);
  }
);
