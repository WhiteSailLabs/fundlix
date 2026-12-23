// Synthetic, loopback-only preview. No real accounts, model calls, mail, or periodic worker.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLocalGuiWorkspace } from '../../src/gui-host/server.mts';
import { createOwnerMemoryHandler } from '../../src/owner-memory/http.mjs';
import { createScheduleManagementReader } from '../../src/schedule/management-read.mts';
import {
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../../src/providers/chat.mts';

export async function launchOwnerWorkspacePreview(
  port = 0,
  { memoryOnly = false, firstUse = false } = {}
) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/owner-workspace-preview-'));
  const cookie = 'fixture-owner=synthetic',
    workspaceId = 'fixture-owner-workspace';
  const now = '2026-12-10T12:00:00.000Z';
  const memoryRow = (body, enabled = true) => ({
    id: randomUUID(),
    body,
    enabled,
    version: 1,
    source: 'manual',
    created_at: now,
    updated_at: now
  });
  let memories = firstUse
    ? []
    : [
        memoryRow('日报先写最值得关注的变化，再解释它和持仓的关系。'),
        memoryRow('暂不跟踪日常收盘价，优先查企业公告和政策原文。', false)
      ];
  const session = () => ({ role: 'owner', workspaceId, temporary: false }),
    authorized = (req) => req.headers.cookie === cookie;
  const bridgeSession = (req) => (req.headers.get('cookie') === cookie ? session() : null);
  let failMemory = false;
  const store = {
    list: () => {
      if (failMemory) throw Error('synthetic memory unavailable');
      return memories;
    },
    get: (_scope, id) => memories.find((row) => row.id === id) ?? null,
    create: (_scope, body, { enabled = true, source }) => {
      const row = memoryRow(body, enabled);
      if (source) row.source = source;
      memories = [row, ...memories];
      return row;
    },
    edit: (_scope, id, version, patch) => {
      const current = memories.find((row) => row.id === id && row.version === version);
      if (!current) return null;
      const next = { ...current, ...patch, version: version + 1 };
      memories = memories.map((row) => (row.id === id ? next : row));
      return next;
    },
    remove: (_scope, id, version) => {
      const count = memories.length;
      memories = memories.filter((row) => row.id !== id || row.version !== version);
      return count !== memories.length;
    }
  };
  // Daily Watch now requires a real PostgreSQL project in the application.
  // This loopback-only UI fixture owns disposable schedules, exposes their
  // actual management read model, and never starts a worker or sends mail.
  const timeZone = 'Asia/Shanghai';
  const schedules =
    memoryOnly || firstUse
      ? []
      : [
          {
            id: 'w' + '1'.repeat(24),
            question: '每个工作日关注黄金与纳指的增量信息',
            localTime: '09:00',
            enabled: true,
            timeZone,
            history: []
          },
          {
            id: 'w' + '2'.repeat(24),
            question: '整理当日值得跟进的基金公告',
            localTime: '20:00',
            enabled: false,
            timeZone,
            history: [{ date: '2026-12-09', status: 'completed' }]
          }
        ];
  const watch = () => ({
    items: schedules,
    timeZone,
    autorun: true,
    emailAvailable: false,
    digest: {
      available: false,
      enabled: false,
      ...(!firstUse && !memoryOnly
        ? {
            localTime: '18:00',
            history: [{ date: '2026-12-09', status: 'accepted' }]
          }
        : {})
    }
  });
  const signIn = { email: 'owner-fixture@example.test', password: randomUUID() };
  const scope = 'synthetic-preview-scope';
  let workspace,
    failSchedules = false,
    dataAvailable = !memoryOnly;
  const dataRequests = [];
  const sendJson = (res, status, data, headers = {}) => {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers
    });
    res.end(JSON.stringify(data));
  };
  const readInput = async (req) => {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > 20_000) throw Error('synthetic fixture request too large');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks));
  };
  const cookieHeader = cookie + '; Path=/; HttpOnly; SameSite=Strict';
  const server = createServer(async (req, res) => {
    try {
      if (['/account/login', '/account/login.mjs', '/account/login.css'].includes(req.url)) {
        const html = req.url === '/account/login';
        const css = req.url === '/account/login.css';
        res.writeHead(200, {
          'content-type':
            (html ? 'text/html' : css ? 'text/css' : 'text/javascript') + '; charset=utf-8'
        });
        res.end(
          await readFile(
            new URL(
              html
                ? '../../src/account-ui/login.html'
                : css
                  ? '../../src/account-ui/login.css'
                  : '../../dist/browser/login.mjs',
              import.meta.url
            )
          )
        );
        return;
      }
      if (req.url === '/api/account/status')
        return sendJson(res, 200, { authenticated: authorized(req) });
      if (req.url === '/api/auth/sign-in/email' && req.method === 'POST') {
        const input = await readInput(req);
        return input.email === signIn.email && input.password === signIn.password
          ? sendJson(res, 200, { status: 'signed-in' }, { 'set-cookie': cookieHeader })
          : sendJson(res, 401, { error: 'INVALID_FIXTURE_LOGIN' });
      }
      if (req.url === '/api/auth/sign-out' && req.method === 'POST')
        return sendJson(res, 200, {}, { 'set-cookie': cookieHeader + '; Max-Age=0' });
      if (req.url === '/preview/sign-in') {
        res.writeHead(303, {
          'set-cookie': cookieHeader,
          location: '/',
          'cache-control': 'no-store'
        });
        res.end();
        return;
      }
      if (!authorized(req)) {
        res.writeHead(403);
        res.end('Open /preview/sign-in on loopback.');
        return;
      }
      if (req.url === '/api/workspace' && !memoryOnly)
        return sendJson(res, 200, {
          projectId: workspaceId,
          mode: 'live-research',
          liveNotice: { freeform: true },
          capabilities: ['owner-memory', 'schedule-management', 'daily-watch'],
          conversations: [],
          sources: [],
          ...(dataAvailable
            ? {
                usageScope: scope,
                dataSources: [{ title: '合成 SOFR', handle: 'sofr', unit: '%', basis: 'synthetic' }]
              }
            : {})
        });
      if (req.url === '/api/daily-watch' && !memoryOnly) {
        if (req.method === 'GET') return sendJson(res, 200, watch());
        if (req.method !== 'POST') return sendJson(res, 405, {});
        const row = await readInput(req);
        if (
          !/^w[a-f0-9]{24}$/.test(row.requestId ?? '') ||
          typeof row.question !== 'string' ||
          typeof row.localTime !== 'string' ||
          typeof row.enabled !== 'boolean' ||
          row.emailEnabled ||
          row.digestEnabled ||
          row.onceOn
        )
          return sendJson(res, 400, { error: 'INVALID_FIXTURE_SCHEDULE' });
        const record = {
          id: row.requestId,
          question: row.question,
          localTime: row.localTime,
          enabled: row.enabled,
          timeZone,
          history: []
        };
        schedules.push(record);
        return sendJson(res, 201, record);
      }
      if (req.url === '/api/owner/data/query' && req.method === 'POST') {
        if (!dataAvailable || req.headers['x-owner-timeline-workspace'] !== scope)
          return sendJson(res, 403, {});
        const row = await readInput(req);
        dataRequests.push(row);
        return row.handle === 'sofr' && row.on === '2026-12-09'
          ? sendJson(res, 200, {
              status: 'available',
              value: '1.234',
              unit: '%',
              source: 'synthetic fixture',
              observedOn: row.on
            })
          : sendJson(res, 400, { error: 'OWNER_DATA_INVALID_QUERY' });
      }
      // The browser's memory client carries the workspace precondition when
      // direct data is advertised. Our local host has no authenticated
      // timeline mount, so validate that fixture precondition here, then
      // forward to the real memory handler using its local host contract.
      // Never pass a foreign/stale scope through to the synthetic store.
      if (!memoryOnly && /^\/api\/owner\/memories(?:\/|$)/.test(req.url ?? '')) {
        const supplied = req.headers['x-owner-timeline-workspace'];
        if (supplied !== (dataAvailable ? scope : undefined))
          return sendJson(res, 412, { error: 'OWNER_TIMELINE_WORKSPACE_CHANGED' });
        delete req.headers['x-owner-timeline-workspace'];
      }
      void workspace.handle(req, res);
    } catch {
      if (!res.headersSent) sendJson(res, 500, { error: 'FIXTURE_FAILURE' });
      else res.end();
    }
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const close = async () => {
    await workspace?.close();
    await new Promise((done) => server.close(done));
    await rm(projectDir, { recursive: true, force: true });
  };
  try {
    workspace = await createLocalGuiWorkspace({
      projectDir,
      origin,
      processRole: 'web',
      env: { ETF_GUI_PROVIDER_KEY: 'synthetic-no-provider-call' },
      liveConfig: {
        gateway: {
          provider: OPENCODE_GO_OWNER_PROVIDER,
          endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
          model: 'glm-5.3-flash',
          apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
        },
        limits: { model: 4 }
      },
      fetchImpl() {
        throw Error('Unexpected external model attempt in synthetic preview');
      },
      ownerMemoryManagement: {
        available: authorized,
        handle: createOwnerMemoryHandler({
          trustedOrigin: origin,
          resolveSession: bridgeSession,
          memoryImport: {
            chooseTool: async ({ tool }) => tool,
            withStore: async (_workspace, work) => work(store)
          },
          store
        })
      },
      scheduleManagement: memoryOnly
        ? undefined
        : {
            available: authorized,
            handle: createScheduleManagementReader({
              resolveSession: bridgeSession,
              listOnce: () => ({ items: [] }),
              listWatch: async () => {
                if (failSchedules) throw Error('synthetic management unavailable');
                return watch();
              }
            })
          }
    });
    return {
      origin,
      close,
      signIn,
      dataRequests,
      setDataAvailable: (flag) => {
        dataAvailable = flag;
      },
      setMemoryUnavailable: (flag) => {
        failMemory = flag;
      },
      setScheduleUnavailable: (flag) => {
        failSchedules = flag;
      }
    };
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const app = await launchOwnerWorkspacePreview(Number(process.argv[2] ?? 8786), {
    memoryOnly: process.argv[3] === '--memory-only'
  });
  console.log(app.origin + '/preview/sign-in');
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app.close());
}
