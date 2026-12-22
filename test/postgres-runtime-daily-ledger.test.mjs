import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, lstat, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import pg from 'pg';
import {
  createResearchProject,
  dailyWatchConfigVersion,
  inspectResearchProject
} from '../src/research-project/project.mts';
import { prepareGuiLiveConfig } from '../src/gui-host/live-config.mts';
import { startLocalGui, startLocalScheduledWorker } from '../src/gui-host/server.mts';
import { seedExistingPostgresDailyHistory } from './fixtures/existing-postgres-daily-history.mjs';
import {
  dailyScope,
  dailyTransaction,
  openPostgresDailyWatch
} from '../src/gui-host/daily-postgres.mts';
import { initializeEmptyDaily } from '../src/gui-host/migrate-daily.mts';
import { acquirePostgresScheduledWorker } from '../src/postgres/scheduled-worker.mts';
import { POSTGRES_SCOPE_LOCK, postgresScopeLockKey } from '../src/postgres/owner-scope.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const limits = { skip: !connectionString && 'requires disposable PostgreSQL', timeout: 45000 };
const env = { ETF_GUI_PROVIDER_KEY: 'fixture-placeholder', ETF_GUI_DAILY_AUTORUN: '0' };
const liveConfig = {
  gateway: {
    provider: 'opencode-go-owner',
    endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    model: 'offline-test',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 1 }
};
const start = Date.parse('2027-02-04T08:50:00+08:00');
const at = start + 600000;
const question = { question: 'Synthetic daily report', localTime: '09:00', enabled: true };
const exec = promisify(execFile);
const read = async (web) => {
  const response = await fetch(web.origin + '/api/daily-watch');
  assert.equal(response.status, 200);
  return response.json();
};

test(
  'scheduled Watch grants preserve a once-only research claim across cold workers',
  limits,
  async (t) => {
    const { projectDir } = await fixture(t);
    const db = {
      workspace: (await inspectResearchProject({ projectDir })).projectId,
      connectionString
    };
    await initializeEmptyDaily(projectDir);
    let now = start;
    const open = () => openPostgresDailyWatch(projectDir, db, false, () => now);
    const web = await open();
    const configVersion = 'fixture-config';
    const route = { route: 'responses/fixture', model: 'fixture/one' };
    const dayMs = 86_400_000;
    const digest = 'fixture-digest';
    await web.digest.save({ enabled: true, localTime: '09:30' }, digest);
    const watch = await web.save(question, undefined, { configVersion });
    const approval = {
      grantId: 'fixture-grant-one',
      startsAtMs: start + 60_000,
      expiresAtMs: start + 3 * dayMs,
      maxCalls: 2
    };
    const expected = await web.scheduledGrantStatus(watch.id);
    assert.equal(expected.activeGrantId, null);
    assert.equal(
      await web.updateScheduledGrant(watch.id, route, configVersion, expected, approval, 2),
      approval.grantId
    );
    await assert.rejects(
      web.updateScheduledGrant(watch.id, route, configVersion, expected, approval, 2),
      /DAILY_SCHEDULED_GRANT_CHANGED/
    );

    now = at;
    assert.equal(await web.claim(configVersion), null);
    const oldInsert = await dailyTransaction(db, false, (tx) =>
      tx.query(
        `INSERT INTO daily_occurrence(watch_id,day,instant,question,conversation_id,message_id,status,email_state,question_revision)
       VALUES($1,'2027-02-04',$2,$3,'synthetic-conversation','synthetic-message','claimed','off',1)`,
        [watch.id, at, question.question]
      )
    );
    assert.equal(oldInsert.rowCount, 0);
    const a = await open();
    const b = await open();
    const claims = await Promise.all([
      a.claim(configVersion, { scheduledGrantRoute: route }),
      b.claim(configVersion, { scheduledGrantRoute: route })
    ]);
    assert.equal(claims.filter(Boolean).length, 1);
    const first = claims.find(Boolean);
    assert.deepEqual(first.scheduledGrant, { grantId: approval.grantId, ordinal: 1 });
    assert.equal(first.emailPending, false);
    await a.settlement(first, 'submitted', 'synthetic-run');
    const dispatch = {
      watchId: first.watchId,
      date: first.date,
      runId: 'synthetic-run',
      scheduledAt: Date.parse(first.scheduledAt),
      ...first.scheduledGrant
    };
    assert.equal(
      await b.authorizeScheduledDispatch(dispatch, { ...route, model: 'other' }, configVersion),
      false
    );
    const decisions = await Promise.all([
      a.authorizeScheduledDispatch(dispatch, route, configVersion),
      b.authorizeScheduledDispatch(dispatch, route, configVersion)
    ]);
    assert.equal(decisions.filter(Boolean).length, 1);
    const cold = await open();
    assert.equal(await cold.authorizeScheduledDispatch(dispatch, route, configVersion), false);
    await cold.settlement(first, 'completed', 'synthetic-run');
    assert.deepEqual(await cold.pendingEmail(), []);
    assert.equal((await cold.list())[0].history[0].status, 'completed');

    now = at + dayMs;
    const second = await cold.claim(configVersion, { scheduledGrantRoute: route });
    assert.deepEqual(second.scheduledGrant, { grantId: approval.grantId, ordinal: 2 });
    const active = await cold.scheduledGrantStatus(watch.id);
    await cold.settlement(second, 'submitted', 'revocation-run');
    assert.equal(
      await web.updateScheduledGrant(watch.id, route, configVersion, active, null, 2),
      null
    );
    assert.equal(
      await cold.authorizeScheduledDispatch(
        {
          watchId: second.watchId,
          date: second.date,
          runId: 'revocation-run',
          scheduledAt: Date.parse(second.scheduledAt),
          ...second.scheduledGrant
        },
        route,
        configVersion
      ),
      false
    );
    await cold.settlement(second, 'completed', 'revocation-run');
    await web.save({ ...question, digestEnabled: true }, watch.id, {
      configVersion,
      digestVersion: digest
    });
    now += 30 * 60_000;
    const digestClaim = await cold.digest.claim(digest, configVersion, true);
    assert.deepEqual(digestClaim.rows, []);
    now = at + 2 * dayMs;
    assert.equal(await cold.claim(configVersion, { scheduledGrantRoute: route }), null);
  }
);
async function fixture(t, existing = true) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/pg-gui-daily-'));
  const settings = {
    OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
    OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: connectionString
  };
  const old = new Map(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  const servers = [];
  t.after(async () => {
    for (const svc of servers) await svc.close();
    for (const [key, previous] of old)
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    await rm(projectDir, { recursive: true, force: true });
  });
  const counters = { models: 0, mail: 0 };
  const opts = {
    projectDir,
    env,
    liveConfig,
    dailyClock: () => at,
    async fetchImpl() {
      counters.models++;
      throw Error('Unexpected model call');
    },
    async onDailyCompleted() {
      counters.mail++;
      throw Error('Unexpected mail');
    }
  };
  const web = async () => {
    const svc = await startLocalGui({ ...opts, processRole: 'web' });
    servers.push(svc);
    return svc;
  };
  const worker = async () => {
    const svc = await startLocalScheduledWorker({
      ...opts,
      env: { ...env, ETF_GUI_DAILY_AUTORUN: '1' }
    });
    servers.push(svc);
    return svc;
  };
  const sidecar = join(projectDir, 'gui-daily-watch');
  if (existing)
    await createResearchProject({
      directory: projectDir,
      config: prepareGuiLiveConfig(liveConfig, env).config
    });
  return { projectDir, web, worker, sidecar, counters };
}

test(
  'PG web opens no SQLite ledger with autorun off; persisted tasks survive a Web restart',
  limits,
  async (t) => {
    const { web, sidecar } = await fixture(t, false);
    const first = await web();
    const response = await fetch(first.origin + '/api/daily-watch', {
      method: 'POST',
      headers: { origin: first.origin, 'content-type': 'application/json' },
      body: JSON.stringify(question)
    });
    assert.equal(response.status, 201);
    const saved = await response.json();
    await first.close();
    const cold = await web();
    const page = await read(cold);
    assert.equal(page.autorun, false);
    assert.deepEqual(
      page.items.map((x) => x.id),
      [saved.id]
    );
    await assert.rejects(lstat(sidecar), { code: 'ENOENT' });
  }
);

test(
  'PG Daily Watch and Digest open, claim and cold-read without the SQLite module',
  limits,
  async (t) => {
    const { projectDir, web, counters, sidecar } = await fixture(t);
    const { projectId } = await inspectResearchProject({ projectDir });
    const cli = async (mode) =>
      JSON.parse(
        (
          await exec(
            process.execPath,
            [
              '--no-experimental-sqlite',
              'test/fixtures/daily-postgres-no-sqlite.mjs',
              mode,
              projectDir,
              projectId
            ],
            { timeout: 15_000 }
          )
        ).stdout
      );
    const { pid, ...before } = await cli('seed');
    const { pid: coldPid, ...cold } = await cli('cold');
    assert.notEqual(coldPid, pid);
    assert.deepEqual(cold, before);
    const page = await read(await web());
    assert.deepEqual(
      page.items.map((item) => item.history),
      cold.history.map((item) => item.history)
    );
    assert.deepEqual(page.digest.history, cold.digest.history);
    assert.deepEqual(counters, { models: 0, mail: 0 });
    await assert.rejects(lstat(sidecar), { code: 'ENOENT' });
  }
);

test('retired daily commands fail before opening any legacy source or connection', async (t) => {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/retired-daily-command-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const archive = join(projectDir, 'gui-daily-watch');
  await mkdir(archive);
  const file = join(archive, 'watch.sqlite');
  const wal = file + '-wal';
  const bytes = Buffer.from('synthetic untouched archive');
  await writeFile(file, bytes);
  await writeFile(wal, bytes);
  for (const mode of ['import', 'verify']) {
    await assert.rejects(
      exec(
        process.execPath,
        ['--no-experimental-sqlite', 'src/gui-host/migrate-daily.mts', mode, projectDir],
        { env: { PATH: process.env.PATH }, timeout: 10000 }
      ),
      (error) => {
        assert.equal(error.code, 1);
        assert.equal(error.stdout, '');
        assert.equal(error.stderr.trim(), 'GUI_DAILY_LEGACY_IMPORT_RETIRED');
        return true;
      }
    );
  }
  assert.deepEqual(await readFile(file), bytes);
  assert.deepEqual(await readFile(wal), bytes);
});

test(
  'PG reads pre-existing Watch and digest identities and holds ambiguous mail across restart',
  limits,
  async (t) => {
    const { projectDir, web, worker, sidecar, counters } = await fixture(t);
    const project = await inspectResearchProject({ projectDir });
    const configVersion = dailyWatchConfigVersion(project);
    const db = { connectionString, workspace: project.projectId };
    const now = at;
    const { watchIds, day, emailVersion, digestVersion, expected } =
      await seedExistingPostgresDailyHistory(db, {
        question: question.question,
        configVersion,
        start,
        due: at
      });
    await assert.rejects(initializeEmptyDaily(projectDir), {
      code: 'GUI_DAILY_INITIALIZE_BINDING_EXISTS'
    });
    const ledger = await openPostgresDailyWatch(projectDir, db, false, () => now);
    assert.deepEqual(await ledger.list({ emailVersion, configVersion, digestVersion }), expected);
    assert.equal(await ledger.claim(configVersion), null);
    assert.equal(await ledger.digest.claim(digestVersion, configVersion, true), null);
    assert.equal(await ledger.digest.confirmed(day, digestVersion), false);
    assert.equal(await ledger.emailConfirmed(watchIds[0], day, emailVersion), false);
    const first = await worker();
    await first.sweepDaily();
    await first.close();
    const cold = await worker();
    await cold.sweepDaily();
    await cold.close();
    const page = await read(await web());
    assert.deepEqual(
      page.items.map((x) => x.id),
      watchIds
    );
    assert.equal(page.items[0].history[0].emailStatus, 'unknown');
    assert.equal(page.items[1].history[0].status, 'unknown');
    assert.equal(page.digest.history[0].status, 'unknown');
    assert.deepEqual(counters, { models: 0, mail: 0 });
    await assert.rejects(lstat(sidecar), { code: 'ENOENT' });
  }
);

test(
  'PG startup and explicit initialization refuse any legacy path without touching it',
  limits,
  async (t) => {
    const { projectDir, web, worker, sidecar, counters } = await fixture(t);
    const { projectId: workspace } = await inspectResearchProject({ projectDir });
    const db = { connectionString, workspace };
    await assert.rejects(web(), { code: 'GUI_DAILY_BINDING_REQUIRED' });
    await mkdir(sidecar);
    const file = join(sidecar, 'watch.sqlite');
    const bytes = Buffer.from('synthetic pre-existing legacy file, not a database to read');
    await writeFile(file, bytes);
    for (const operation of [web, worker, () => initializeEmptyDaily(projectDir)])
      await assert.rejects(operation(), { code: 'GUI_DAILY_MIGRATION_REQUIRED' });
    assert.equal(await dailyTransaction(db, true, async (_tx, origin) => origin), undefined);
    assert.deepEqual(await readFile(file), bytes);
    assert.deepEqual(counters, { models: 0, mail: 0 });
  }
);

test(
  'PG initializes only a completely empty workspace, under the existing Worker lease',
  limits,
  async (t) => {
    const { projectDir, web, sidecar, counters } = await fixture(t);
    const { projectId: workspace } = await inspectResearchProject({ projectDir });
    const db = { connectionString, workspace };
    const lease = await acquirePostgresScheduledWorker(db);
    try {
      await assert.rejects(initializeEmptyDaily(projectDir), {
        code: 'SCHEDULED_WORKER_ALREADY_RUNNING'
      });
    } finally {
      await lease.close();
    }
    const cli = async () =>
      JSON.parse(
        (
          await exec(
            process.execPath,
            [
              '--no-experimental-sqlite',
              'src/gui-host/migrate-daily.mts',
              'initialize-empty',
              projectDir
            ],
            { timeout: 15000 }
          )
        ).stdout
      );
    const empty = {
      verified: true,
      counts: { watch: 0, occurrence: 0, digest_config: 0, digest_day: 0 }
    };
    assert.deepEqual(await cli(), empty);
    assert.deepEqual(await cli(), empty);
    const gui = await web();
    const result = await fetch(gui.origin + '/api/daily-watch', {
      method: 'POST',
      headers: { origin: gui.origin, 'content-type': 'application/json' },
      body: JSON.stringify(question)
    });
    assert.equal(result.status, 201);
    const before = await read(gui);
    await assert.rejects(initializeEmptyDaily(projectDir), {
      code: 'GUI_DAILY_INITIALIZE_NOT_EMPTY'
    });
    assert.deepEqual(await read(gui), before);
    assert.deepEqual(counters, { models: 0, mail: 0 });
    await assert.rejects(lstat(sidecar), { code: 'ENOENT' });
  }
);

test(
  'PG concurrent Web/Worker writers and lost claim acknowledgement do not duplicate or expose cross-project rows',
  limits,
  async (t) => {
    const { projectDir } = await fixture(t);
    const db = {
      workspace: (await inspectResearchProject({ projectDir })).projectId,
      connectionString
    };
    await initializeEmptyDaily(projectDir);
    let now = start;
    const open = () => openPostgresDailyWatch(projectDir, db, false, () => now);
    const a = await open(),
      b = await open();
    const requestId = 'w123456789012345678901234';
    const input = { ...question, requestId, emailEnabled: true };
    const options = { emailVersion: 'confirmed', fullWatchEmail: true };
    const [one, two] = await Promise.all([
      a.save(input, undefined, options),
      b.save(input, undefined, options)
    ]);
    assert.deepEqual(one, two);
    await assert.rejects(
      b.save({ ...input, question: 'mismatch' }, undefined, options),
      /GUI_DAILY_ID_CONFLICT/
    );
    const blocker = new pg.Client({ connectionString });
    await blocker.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(POSTGRES_SCOPE_LOCK, [postgresScopeLockKey(dailyScope(db.workspace))]);
      const edit = b.save({ ...question, question: 'Edited' }, one.id);
      assert.equal((await a.list())[0].question, question.question);
      await blocker.query('ROLLBACK');
      await edit;
    } finally {
      await blocker.end();
    }
    const digest = 'destination';
    const item = await b.save(
      { ...question, question: 'Later', localTime: '09:15', digestEnabled: true },
      undefined,
      { digestVersion: digest }
    );
    await a.digest.save({ localTime: '09:00', enabled: true }, digest);
    now = at;
    const [slot, other] = await Promise.all([
      a.digest.claim(digest, null, true),
      b.digest.claim(digest, null, true)
    ]);
    assert.equal([slot, other].filter(Boolean).length, 1);
    const { date } = slot ?? other;
    assert.equal(await a.digest.confirmed(date, digest), true);
    await b.save({ ...question, localTime: '09:15', digestEnabled: false }, item.id);
    assert.equal(await a.digest.confirmed(date, digest), false);
    const original = pg.Client.prototype.query;
    let injected = 0;
    try {
      pg.Client.prototype.query = async function (sql, ...args) {
        const result = await original.call(this, sql, ...args);
        if (sql === 'COMMIT' && injected++ === 0) throw Error('Synthetic lost ACK');
        return result;
      };
      await assert.rejects(a.claim(), /POSTGRES_ACK_UNKNOWN/);
    } finally {
      pg.Client.prototype.query = original;
    }
    assert.equal(injected, 1);
    const cold = await open();
    assert.equal((await cold.pending()).length, 1);
    assert.equal(await cold.claim(), null);
    const [claim] = await cold.pending();
    await a.freezeBaseline(claim, null);
    await assert.rejects(
      b.freezeBaseline(claim, { unexpected: true }),
      /GUI_DAILY_BASELINE_CHANGED/
    );
    await b.settlement(claim, 'completed', 'run-1');
    assert.equal(
      await a.emailConfirmed(one.id, claim.date, 'confirmed', { fullWatchEmail: true }),
      true
    );
    await a.save({ ...question, emailEnabled: false }, one.id);
    assert.equal(
      await b.emailConfirmed(one.id, claim.date, 'confirmed', { fullWatchEmail: true }),
      false
    );
    const isolated = await openPostgresDailyWatch(
      projectDir,
      { ...db, workspace: randomUUID() },
      true
    );
    assert.deepEqual(await isolated.list(), []);
    now += 86400000;
    const pair = await Promise.all([a.claim(), b.claim()]);
    assert.equal(pair.filter(Boolean).length, 1);
  }
);

test(
  'PG digest delivery rechecks consent asynchronously and never authorizes a legacy sync callback',
  limits,
  async (t) => {
    const { projectDir } = await fixture(t, false);
    let now = start,
      attempts = 0,
      sends = 0;
    let web;
    const ownerDailyDigest = {
      version: 'digest-fixture',
      recipientPreview: 'owner@example.invalid',
      async deliver(job) {
        attempts++;
        assert.equal(job.confirmed(), false);
        assert.equal(await job.confirmCurrent(), true);
        const response = await post('/api/daily-digest', { enabled: false, localTime: '09:00' });
        assert.equal(response.status, 200);
        if (await job.confirmCurrent()) sends++;
        return { status: 'not-dispatched' };
      }
    };
    const options = {
      projectDir,
      env,
      liveConfig,
      ownerDailyDigest,
      dailyClock: () => now,
      fetchImpl() {
        assert.fail('No model call allowed');
      }
    };
    web = await startLocalGui({ ...options, processRole: 'web' });
    const post = (path, body) =>
      fetch(web.origin + path, {
        method: 'POST',
        headers: { origin: web.origin, 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
    let worker;
    try {
      const consentToken = (await read(web)).digest.consentToken;
      assert.equal(
        (
          await post('/api/daily-watch', {
            ...question,
            digestEnabled: true,
            digestConsentToken: consentToken
          })
        ).status,
        201
      );
      assert.equal(
        (await post('/api/daily-digest', { enabled: true, localTime: '09:00', consentToken }))
          .status,
        200
      );
      worker = await startLocalScheduledWorker(options);
      now = at;
      await worker.sweepDigest();
      await worker.sweepDigest();
      assert.deepEqual([attempts, sends], [1, 0]);
      const page = await read(web);
      assert.equal(page.digest.enabled, false);
      assert.equal(page.digest.history[0].status, 'not-dispatched');
    } finally {
      await worker?.close();
      await web.close();
    }
  }
);
