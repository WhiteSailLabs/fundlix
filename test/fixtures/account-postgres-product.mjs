import assert from 'node:assert/strict';
import * as family from '../../fixtures/family-review/demo.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { startLocalGui } from '../../src/gui-host/server.mts';
import { parseGuiLiveProjectConfig } from '../../src/gui-host/live-config.mts';
import { initializeEmptyDaily } from '../../src/gui-host/migrate-daily.mts';
import { accountProjectBasename } from '../../src/account/site.mts';
import { startPostgresAccountSite } from '../../src/account/postgres-workspace.mts';
import { createResearchProject } from '../../src/research-project/project.mts';
import {
  OPENAI_RESPONSES_ENDPOINT,
  OPENAI_RESPONSES_MODEL,
  OWNER_OPENAI_PRIMARY_PROFILE
} from '../../src/providers/openai-responses.mts';

const sha = (text) => createHash('sha256').update(text).digest('hex');

function call(site, path, options = {}) {
  const { body, cookie, headers = {} } = options;
  const bytes = body === undefined ? undefined : JSON.stringify(body);
  const method = bytes === undefined ? 'GET' : 'POST';
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: site.port,
        path,
        method,
        headers: {
          host: new URL(site.origin).host,
          ...(bytes === undefined
            ? {}
            : {
                origin: site.origin,
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(bytes)
              }),
          ...(cookie ? { cookie } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode,
            cookies: res.headers['set-cookie'],
            text,
            data: res.headers['content-type']?.includes('application/json')
              ? JSON.parse(text)
              : null
          });
        });
      }
    );
    req.setTimeout(5000, () => req.destroy(new Error('synthetic request deadline')));
    req.on('error', reject);
    req.end(bytes);
  });
}

async function signIn(site, { email, password }) {
  const r = await call(site, '/api/auth/sign-in/email', { body: { email, password } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.data, { status: 'signed-in' });
  const cookie = r.cookies.find((x) => x.startsWith('__Secure-open-etf-account.session_token='));
  assert.ok(cookie);
  return cookie.split(';')[0];
}

async function report(site, workspace, cookie) {
  const c = await call(site, '/api/conversations', { body: {}, cookie });
  assert.equal(c.status, 201);
  const messageId = 'synthetic-' + randomUUID();
  const submitted = await call(site, '/api/conversations/' + c.data.id + '/messages', {
    body: {
      messageId,
      question: 'Use this synthetic page for the scoped PostgreSQL account receipt.',
      sourceId: workspace.sources[0].id
    },
    cookie
  });
  assert.equal(submitted.status, 202, submitted.text);
  const path = '/api/conversations/' + c.data.id + '/messages/' + messageId + '/report.md';
  for (let i = 0; i < 120; i++) {
    const reply = await call(site, path, { cookie });
    if (reply.status === 200) return { path, hash: sha(reply.text) };
    await delay(40);
  }
  assert.fail('original report not readable');
}

async function launch(
  configPath,
  { mode = 'postgres-fixture-accounts', entry = 'src/account-cli.mjs', env } = {}
) {
  const child = spawn(process.execPath, [entry, 'serve', '--config', configPath], {
    env,
    stdio: ['ignore', 'pipe', 'ignore']
  });
  const output = createInterface({ input: child.stdout });
  const exit = once(child, 'exit');
  const stop = async () => {
    child.kill('SIGTERM');
    await exit;
  };
  try {
    const [line] = await Promise.race([
      once(output, 'line', { signal: AbortSignal.timeout(12000) }),
      exit.then(() => {
        throw new Error('account Postgres CLI did not become ready');
      })
    ]);
    const r = JSON.parse(line);
    assert.equal(r.mode, mode);
    assert.ok(Number.isInteger(r.loopbackPort));
    return { port: r.loopbackPort, origin: r.origin, close: stop, exit };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    output.close();
  }
}

async function refuse(at, config, code, env) {
  const configPath = join(at, 'refuse-' + randomUUID() + '.json');
  await writeFile(configPath, JSON.stringify(config), { mode: 0o600, flag: 'wx' });
  const result = spawnSync(
    process.execPath,
    ['src/account-cli.mjs', 'serve', '--config', configPath],
    {
      encoding: 'utf8',
      env,
      timeout: 10000
    }
  );
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), code);
}

async function exerciseHostedOpenAI({ admin, at, getRuntimeOptions, users, subjects, runtimeUrl }) {
  const migration = await readFile('scripts/deploy/postgres-daily-watch.sql', 'utf8');
  await admin.query(
    migration
      .replace('\\set ON_ERROR_STOP on\n', '')
      .replaceAll(':"runtime_role"', '"fixture_project_runtime"')
  );
  await admin.query('UPDATE open_etf_account."rateLimit" SET "lastRequest" = 1');
  const launchConfig = {
    ownerOpenAIPrimary: OWNER_OPENAI_PRIMARY_PROFILE,
    gateway: {
      provider: 'openai-direct',
      protocol: 'responses',
      endpoint: OPENAI_RESPONSES_ENDPOINT,
      model: OPENAI_RESPONSES_MODEL,
      apiKeyEnv: 'ETF_OPENAI_API_KEY',
      maxOutputTokens: 1024
    },
    limits: { model: 4, maxRounds: 4, timeoutMs: 120000 }
  };
  const projectRoot = join(at, 'native-openai-projects');
  await mkdir(projectRoot, { mode: 0o700 });
  const projectDir = join(projectRoot, accountProjectBasename(subjects[0]));
  const project = await createResearchProject({
    directory: projectDir,
    config: parseGuiLiveProjectConfig(launchConfig)
  });
  await initializeEmptyDaily(projectDir);
  const recordPath = join(projectDir, 'project.json');
  const original = await readFile(recordPath);
  const credentials = join(at, 'owner-slot-fixture');
  await mkdir(credentials, { mode: 0o700 });
  const stage = join(credentials, 'fundlix-owner-openai-stage.key');
  await writeFile(stage, 'synthetic-no-paid-or-remote-request\n', { mode: 0o600 });
  const liveConfigFile = join(at, 'owner-native-launch.json');
  await writeFile(liveConfigFile, JSON.stringify(launchConfig), { mode: 0o600 });
  const config = {
    ...getRuntimeOptions(),
    projectRoot,
    port: 0,
    owners: [{ subject: subjects[0], projectId: project.projectId }],
    ownerOpenAI: { environment: 'stage', configSha256: project.configSha256, liveConfigFile },
    ownerData: {
      profile: 'fundlix-owner-sources@1',
      environment: 'stage',
      projectId: project.projectId,
      configSha256: project.configSha256
    }
  };
  await writeFile(join(credentials, 'fundlix-data-fred-stage.key'), 'synthetic-no-paid-fred', {
    mode: 0o400
  });
  await writeFile(join(credentials, 'fundlix-data-wind-production.key'), 'synthetic-no-paid-wind', {
    mode: 0o400
  });
  const tracePath = join(at, 'owner-data-fetch-trace.jsonl');
  const preloadPath = join(at, 'owner-data-test-preload.mjs');
  await writeFile(
    preloadPath,
    `
    import { appendFileSync } from 'node:fs';

    let modelCall = 0;
    const log = (entry) => appendFileSync(${JSON.stringify(tracePath)}, JSON.stringify(entry) + '\\n');
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.startsWith('https://markets.newyorkfed.org/api/rates/secured/sofr/search.json?')) {
        log({ kind: 'sofr', url, method: init?.method });
        return Response.json({ refRates: [{ type: 'SOFR', effectiveDate: '2026-12-19', percentRate: 5.31 }] });
      }
      if(url.startsWith('https://api.stlouisfed.org/fred/series/observations?')){
        if(new URL(url).searchParams.get('api_key')!=='synthetic-no-paid-fred')throw Error();
        log({kind:'fred'});
        return Response.json({count:1,observations:[{date:'2025-01-03',value:'4.5',realtime_start:'2025-01-03',realtime_end:'2025-01-03'}]});
      }
      if (url === ${JSON.stringify(OPENAI_RESPONSES_ENDPOINT)}) {
        const body = JSON.parse(init.body);
        log({ kind: 'model', tools: body.tools?.map((tool) => tool.name) ?? [] });
        const outputs = body.input.filter((item) => item.type === 'function_call_output');
        let output;
        if (modelCall++ === 0) {
          output = { type: 'function_call', status: 'completed', call_id: 'call_data_search',
            name: 'search_data', arguments: '{"text":"SOFR"}' };
        } else if (!outputs.some((item) => item.call_id === 'call_data_describe')) {
          const prior = JSON.parse(outputs.at(-1).output);
          const handle = prior.value.items[0].handle;
          output = { type: 'function_call', status: 'completed', call_id: 'call_data_describe',
            name: 'describe_data', arguments: JSON.stringify({ handle }) };
        } else if (!outputs.some((item) => item.call_id === 'call_data_query')) {
          const prior = JSON.parse(outputs.at(-1).output);
          const handle = prior.value.handle;
          if (handle !== 'nyfed-sofr' || prior.value.unit !== 'percent')
            throw Error('Wrong Data description');
          output = { type: 'function_call', status: 'completed', call_id: 'call_data_query',
            name: 'query_data', arguments: JSON.stringify({ handle, on: '2026-12-19' }) };
        } else {
          const result = JSON.parse(outputs.at(-1).output);
          if (result.status !== 'succeeded' || result.value.value !== '5.31' ||
              result.value.source.identityEvidence !== 'verified-response')
            throw Error('Expected a verified New York Fed tool result');
          output = { type: 'message', role: 'assistant', status: 'completed',
            content: [{ type: 'output_text', text: 'The New York Fed SOFR for 2026-12-19 was 5.31 percent.' }] };
        }
        return Response.json({ object: 'response', model: ${JSON.stringify(OPENAI_RESPONSES_MODEL)}, status: 'completed', output: [output] });
      }
      throw Error('Unexpected transport');
    };
  `,
    { mode: 0o600, flag: 'wx' }
  );
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: at,
    LANG: 'C.UTF-8',
    OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
    OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: runtimeUrl,
    FUNDLIX_OWNER_ENVIRONMENT: 'stage',
    CREDENTIALS_DIRECTORY: credentials,
    NODE_OPTIONS: '--import=' + preloadPath
  };
  await refuse(at, config, 'ACCOUNT_OWNER_OPENAI_ENVIRONMENT', {
    ...env,
    FUNDLIX_OWNER_ENVIRONMENT: 'production'
  });
  await refuse(
    at,
    {
      ...config,
      ownerOpenAI: { ...config.ownerOpenAI, configSha256: '9'.repeat(64) },
      ownerData: { ...config.ownerData, configSha256: '9'.repeat(64) }
    },
    'ACCOUNT_OWNER_OPENAI_PROJECT',
    env
  );
  await refuse(
    at,
    { ...config, owners: [...config.owners, { subject: subjects[1], projectId: randomUUID() }] },
    'ACCOUNT_OWNER_OPENAI_CONFIG',
    env
  );
  // A configured production slot and an ambient key never substitute for Stage.
  const alternate = join(credentials, 'fundlix-owner-openai-production.key');
  await rename(stage, alternate);
  await refuse(at, config, 'ACCOUNT_OWNER_OPENAI_CREDENTIAL', {
    ...env,
    ETF_OPENAI_API_KEY: 'unused-ambient-synthetic'
  });
  await rename(alternate, stage);
  const launchPath = join(at, 'owner-native-pg.json');
  await writeFile(launchPath, JSON.stringify(config), { mode: 0o600 });
  const entry = process.env.OPEN_ACCOUNT_TEST_BUILT_ENTRY || 'src/account-cli.mjs';
  const open = () => launch(launchPath, { mode: 'postgres-owner-openai', entry, env });
  let app = await open();
  try {
    assert.equal((await call(app, '/api/workspace')).status, 401);
    const other = await call(app, '/api/auth/sign-in/email', {
      body: { email: users[1].email, password: users[1].password }
    });
    assert.equal(other.status, 401);
    const owner = await signIn(app, users[0]);
    const readOwner = async (expectData) => {
      const workspace = await call(app, '/api/workspace', { cookie: owner });
      assert.equal(workspace.status, 200);
      assert.equal(workspace.data.mode, 'live-research');
      assert.equal(workspace.data.projectId, project.projectId);
      assert.doesNotMatch(workspace.text, /synthetic-no-paid/);
      const { tools } = workspace.data.toolCatalog;
      assert.equal(
        tools.some((tool) => tool.label === 'Fundlix Data' && tool.note.includes('SOFR')),
        expectData
      );
      assert.equal(workspace.data.liveNotice.connectivity.search, false);
      assert.deepEqual((await call(app, '/api/daily-watch', { cookie: owner })).data.items, []);
    };
    await readOwner(true);
    const dataPath = '/api/owner/data/query';
    const workspace = (await call(app, '/api/workspace', { cookie: owner })).data;
    assert.deepEqual(
      workspace.dataSources.map((row) => row.handle),
      ['nyfed-sofr', 'bls-cpi-u', 'fred-dgs10', 'boc-usd-cad', 'ecb-eur-usd']
    );
    const query = { handle: 'fred-dgs10', on: '2025-01-03' };
    const headers = { 'x-owner-timeline-workspace': workspace.usageScope };
    assert.equal((await call(app, dataPath, { body: query, headers })).status, 401);
    assert.equal((await call(app, dataPath, { body: query, cookie: owner })).status, 412);
    const privateQuery = (body) => call(app, dataPath, { body, cookie: owner, headers });
    assert.equal((await privateQuery({ ...query, apiKey: 'x' })).status, 400);
    const fred = await privateQuery(query);
    assert.equal(fred.status, 200, fred.text);
    assert.equal(fred.data.value, '4.5');
    assert.doesNotMatch(fred.text, /synthetic-no-paid/);
    const conversation = await call(app, '/api/conversations', { body: {}, cookie: owner });
    assert.equal(conversation.status, 201, conversation.text);
    const messageId = 'owner-data-' + randomUUID();
    const submitted = await call(app, '/api/conversations/' + conversation.data.id + '/messages', {
      body: { messageId, question: 'Read the approved SOFR dataset for 2026-12-19.' },
      cookie: owner
    });
    assert.equal(submitted.status, 202, submitted.text);
    let completed = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      const state = await call(app, '/api/conversations/' + conversation.data.id, {
        cookie: owner
      });
      const message = state.data?.messages?.find((entry) => entry.id === messageId);
      if (message && !message.working && message.status === 'completed') {
        completed = true;
        break;
      }
      await delay(40);
    }
    assert.equal(completed, true, 'Owner Data Run must complete through the normal Web scheduler.');
    const trace = (await readFile(tracePath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(trace.filter((entry) => entry.kind === 'sofr').length, 1);
    assert.deepEqual(
      trace
        .filter((entry) => entry.kind === 'model')
        .map((entry) => entry.tools.filter((name) => name.endsWith('_data'))),
      [
        ['search_data', 'describe_data', 'query_data'],
        ['search_data', 'describe_data', 'query_data'],
        ['search_data', 'describe_data', 'query_data'],
        ['search_data', 'describe_data', 'query_data']
      ]
    );
    const path = '/api/conversations/' + conversation.data.id + '/messages/' + messageId;
    const progress = await call(app, path + '/progress', { cookie: owner });
    const body = await call(app, path + '/body', { cookie: owner });
    assert.equal(progress.status, 200);
    assert.deepEqual(
      progress.data.steps.filter((step) => step.code === 'tool_returned').map((step) => step.label),
      ['检索数据目录已返回', '查看数据口径已返回', '查询数据已返回']
    );
    assert.equal(body.status, 200);
    assert.equal(body.data.messageId, messageId);
    assert.equal(body.data.conversationId, conversation.data.id);
    assert.match(body.data.body.text, /SOFR.*5[.]31/);
    assert.equal(body.data.body.sha256, sha(body.data.body.text));
    await app.close();
    assert.deepEqual(await app.exit, [0, null]);
    // The saved answer stays readable after restart with no Data binding.
    const { ownerData: _pins, ...withoutData } = config;
    await writeFile(launchPath, JSON.stringify(withoutData), { mode: 0o600 });
    app = await open();
    await readOwner(false);
    assert.equal((await privateQuery(query)).status, 404);
    const cold = await call(app, path + '/body', { cookie: owner });
    assert.equal(cold.status, 200);
    assert.deepEqual(cold.data, body.data);
    assert.equal((await readFile(tracePath, 'utf8')).trim().split('\n').length, trace.length);
    assert.deepEqual(await readFile(recordPath), original);
  } finally {
    await app.close();
  }

  // Production-shaped Owner Web accepts a current Watch consent with no
  // relay material. The existing Worker is deliberately absent in this test.
  await writeFile(alternate, 'synthetic-no-paid-or-remote-request\n', { mode: 0o600, flag: 'wx' });
  const { ownerData: _data, ...production } = config;
  await writeFile(
    launchPath,
    JSON.stringify({
      ...production,
      ownerOpenAI: { ...production.ownerOpenAI, environment: 'production' }
    }),
    { mode: 0o600 }
  );
  const productionEnv = {
    ...env,
    FUNDLIX_OWNER_ENVIRONMENT: 'production',
    ETF_OWNER_WATCH_MAIL_CONSENT_ENABLED: '1',
    ETF_SCHEDULED_SMTP_VERIFIED_TO: 'owner-watch@example.test',
    ETF_SCHEDULED_SMTP_VERIFIED_TO_VERSION: 'watch-v1'
  };
  const openConsent = (settings) =>
    launch(launchPath, {
      mode: 'postgres-owner-openai',
      entry,
      env: settings
    });
  const api = '/api/daily-watch';
  const next = {
    question: 'Synthetic future evening watch',
    localTime: '20:00',
    enabled: false,
    emailEnabled: true
  };
  // Same production-shaped input and unchanged owner/transport, first with
  // the legacy (default-off) Web mount, then with the explicit consent binding.
  app = await openConsent({ ...productionEnv, ETF_OWNER_WATCH_MAIL_CONSENT_ENABLED: '0' });
  let owner, saved;
  try {
    owner = await signIn(app, users[0]);
    const legacy = await call(app, api, { cookie: owner });
    assert.equal(legacy.status, 200);
    assert.equal(legacy.data.emailAvailable, false);
    assert.equal(legacy.data.emailConsentToken, undefined);
    assert.equal((await call(app, api, { cookie: owner, body: next })).status, 400);
  } finally {
    await app.close();
  }
  app = await openConsent(productionEnv);
  try {
    const initial = await call(app, api, { cookie: owner });
    assert.equal(initial.status, 200);
    assert.equal(initial.data.autorun, false);
    assert.equal(initial.data.emailAvailable, true);
    assert.equal(initial.data.emailPreview, 'o***@example.test');
    assert.match(initial.data.emailConsentToken, /^[a-f0-9-]{36}$/);
    assert.doesNotMatch(initial.text, /owner-watch@|watch-v1|synthetic-no-paid/);
    assert.equal((await call(app, api, { cookie: owner, body: next })).status, 409);
    const created = await call(app, api, {
      cookie: owner,
      body: { ...next, emailConsentToken: initial.data.emailConsentToken }
    });
    assert.equal(created.status, 201, created.text);
    saved = created.data.id;
    const read = (await call(app, api, { cookie: owner })).data;
    assert.equal(read.items.find((row) => row.id === saved).emailConfirmed, true);
    assert.deepEqual(read.items.find((row) => row.id === saved).history, []);
  } finally {
    await app.close();
  }
  app = await openConsent({ ...productionEnv, ETF_SCHEDULED_SMTP_VERIFIED_TO_VERSION: 'watch-v2' });
  try {
    const row = (await call(app, api, { cookie: owner })).data.items.find(
      (row) => row.id === saved
    );
    assert.equal(row.emailConfirmed, false);
    assert.deepEqual(row.history, []);
  } finally {
    await app.close();
  }
}

export async function exercisePostgresAccountProduct({
  admin,
  port,
  at,
  getRuntimeOptions,
  users,
  subjects
}) {
  // The parent fixture has only a disposable placeholder workspace schema.
  // Use the checked-in, unchanged v1 runtime schema rather than a fake.
  // Age the previous subtest's fixture-only throttle entries so the next
  // independent scenario starts in a fresh window without weakening policy.
  await admin.query('UPDATE open_etf_account."rateLimit" SET "lastRequest" = 1');
  const password = randomBytes(32).toString('base64url');
  await admin.query('ALTER SCHEMA open_etf_runtime RENAME TO placeholder_runtime');
  await admin.query("CREATE ROLE fixture_project_runtime LOGIN PASSWORD '" + password + "'");
  const migration = await readFile('scripts/deploy/postgres-runtime.sql', 'utf8');
  assert.deepEqual(
    migration.split('\n').filter((s) => s.startsWith('\\')),
    ['\\set ON_ERROR_STOP on']
  );
  await admin.query(
    migration
      .replace('\\set ON_ERROR_STOP on\n', '')
      .replaceAll(':"runtime_role"', '"fixture_project_runtime"')
  );
  const household = await readFile('scripts/deploy/postgres-household.sql', 'utf8');
  await admin.query(
    household
      .replace('\\set ON_ERROR_STOP on\n', '')
      .replaceAll(':"runtime_role"', '"fixture_project_runtime"')
  );
  const runtimeUrl =
    'postgresql://fixture_project_runtime:' + password + '@127.0.0.1:' + port + '/postgres';
  const envNames = ['OPEN_ETF_AGENT_RUNTIME_STORE', 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'];
  const saved = envNames.map((name) => process.env[name]);
  const restore = () =>
    envNames.forEach((name, i) =>
      saved[i] === undefined ? delete process.env[name] : (process.env[name] = saved[i])
    );
  let app;
  const projectRoot = join(at, 'projects');
  await mkdir(projectRoot, { mode: 0o700 });
  const config = {
    ...getRuntimeOptions(),
    projectRoot,
    port: 0,
    owners: subjects.map((subject) => ({ subject, projectId: randomUUID() }))
  };
  try {
    delete process.env[envNames[0]];
    delete process.env[envNames[1]];
    await refuse(at, config, 'ACCOUNT_PG_RUNTIME_REQUIRED');
    process.env[envNames[0]] = 'postgres';
    await refuse(at, config, 'PROJECT_POSTGRES_URL_REQUIRED');
    process.env[envNames[1]] = runtimeUrl;
    await assert.rejects(
      startPostgresAccountSite({
        ...config,
        owners: [{ subject: 'not-actually-provisioned', projectId: randomUUID() }]
      }),
      { code: 'ACCOUNT_PG_SUBJECTS_REQUIRED' }
    );
    await refuse(
      at,
      { ...config, databaseUrlFile: join(at, 'not-present.url') },
      'ACCOUNT_PG_UNAVAILABLE'
    );
    await assert.rejects(startPostgresAccountSite(config), { code: 'ENOENT' });
    assert.deepEqual(await readdir(projectRoot), []);
    // A separate explicit operator bootstrap before the account service opens.
    for (const pin of config.owners) {
      const projectDir = join(projectRoot, accountProjectBasename(pin.subject));
      const boot = await startLocalGui({ projectDir, env: Object.freeze({}) });
      try {
        const r = await call(
          { origin: boot.origin, port: Number(new URL(boot.origin).port) },
          '/api/workspace'
        );
        assert.equal(r.status, 200);
        pin.projectId = r.data.projectId;
      } finally {
        await boot.close();
      }
    }
    const firstPath = join(projectRoot, accountProjectBasename(subjects[0]));
    const recordPath = join(firstPath, 'project.json');
    const before = await readFile(recordPath);
    await refuse(
      at,
      { ...config, owners: [{ ...config.owners[0], projectId: randomUUID() }] },
      'GUI_EXISTING_PROJECT_BINDING'
    );
    await refuse(at, { ...config, storeId: randomUUID() }, 'ACCOUNT_PG_STORE_MISMATCH');
    app = await startPostgresAccountSite(config);
    const a = await signIn(app, users[0]),
      b = await signIn(app, users[1]);
    const guestAttempt = await call(app, '/api/workspace', {
      headers: { 'x-etf-guest-session': 'synthetic-guest' }
    });
    assert.equal(guestAttempt.status, 401);
    const wa = await call(app, '/api/workspace', { cookie: a });
    const wb = await call(app, '/api/workspace', { cookie: b });
    assert.equal(wa.data.projectId, config.owners[0].projectId);
    assert.equal(wb.data.projectId, config.owners[1].projectId);
    assert.notEqual(wa.data.projectId, wb.data.projectId);
    // Exercise the account server's actual authenticated composition and a cold CLI restart.
    const projectId = wa.data.projectId;
    const familyCall = (cookie, request) =>
      call(app, '/api/account/family-review', { cookie, body: { projectId, request } });
    assert.equal((await familyCall(a, { action: 'index' })).status, 403);
    const now = Date.now();
    await writeFile(
      join(projectRoot, 'household-' + projectId + '.json'),
      JSON.stringify({
        owner: accountProjectBasename(subjects[0]),
        projectId,
        householdId: randomUUID(),
        expiresAt: now + 3600000,
        revoked: [],
        operations: ['read', 'confirm'],
        reviewAccounts: []
      }),
      { mode: 0o600, flag: 'wx' }
    );
    const approve = async (value) => {
      const draft = await familyCall(a, { action: 'preview', value, parent: null });
      assert.equal(draft.status, 200, draft.text);
      const version = draft.data.draft.version;
      assert.equal((await familyCall(a, { action: 'review', version })).status, 200);
      assert.equal(
        (await familyCall(a, { action: 'confirm', version, confirm: true })).status,
        200
      );
      return version;
    };
    const ledger = await approve(family.ledger());
    const grant = await approve({
      ...family.grant(ledger),
      recipient: accountProjectBasename(subjects[1]),
      startsAt: now,
      expiresAt: now + 600000
    });
    const access = { action: 'shared', grant, purpose: 'asset-review', operation: 'read' };
    assert.deepEqual((await familyCall(b, access)).data.summary, [
      { id: 'treasury', cents: 100000000 }
    ]);
    assert.equal((await familyCall(b, { action: 'read', version: ledger })).status, 403);
    const original = await report(app, wa.data, a);
    assert.equal((await call(app, original.path, { cookie: b })).status, 404);
    const out = await call(app, '/api/auth/sign-out', { body: {}, cookie: a });
    assert.equal(out.status, 200);
    const active = await signIn(app, users[0]);
    await app.close();
    app = undefined;

    const configPath = join(at, 'product-fixture.json');
    await writeFile(configPath, JSON.stringify(config), { mode: 0o600, flag: 'wx' });
    app = await launch(configPath);
    assert.equal((await familyCall(a, { action: 'index' })).status, 401);
    assert.equal((await familyCall(b, access)).status, 200);
    assert.equal(
      (await familyCall(active, { action: 'revoke', version: grant, confirm: true })).status,
      200
    );
    assert.equal((await familyCall(b, access)).status, 403);
    const cold = await call(app, original.path, { cookie: active });
    assert.equal(cold.status, 200);
    assert.equal(sha(cold.text), original.hash);
    assert.equal((await call(app, original.path, { cookie: a })).status, 401);
    assert.equal((await call(app, original.path, { cookie: b })).status, 404);
    assert.deepEqual(await readFile(recordPath), before);
    assert.equal((await lstat(recordPath)).isFile(), true);
    const names = await readdir(projectRoot, { recursive: true });
    assert.ok(
      !names.some((name) => /\.sqlite(?:[-.]|$)/.test(name)),
      'no SQLite in either product Workspace'
    );
    await app.close();
    assert.deepEqual(await app.exit, [0, null]);
    app = undefined;

    // An already-existing, valid auth session cannot claim an unbound slug.
    app = await startPostgresAccountSite({ ...config, owners: [config.owners[0]] });
    assert.equal((await call(app, '/api/workspace', { cookie: b })).status, 401);
    assert.deepEqual((await call(app, '/api/account/status', { cookie: b })).data, {
      authenticated: false
    });
    assert.equal((await call(app, original.path, { cookie: active })).status, 200);
    await app.close();
    app = undefined;
    await exerciseHostedOpenAI({ admin, at, getRuntimeOptions, users, subjects, runtimeUrl });
  } finally {
    try {
      await app?.close();
    } finally {
      restore();
    }
  }
}
