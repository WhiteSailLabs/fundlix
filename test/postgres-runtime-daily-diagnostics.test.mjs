import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import {
  dailyBriefDiagnostics,
  dailyBriefSchedulerDiagnostics
} from '../src/gui-host/daily-brief-diagnostics.mts';
import { startLocalScheduledWorker } from '../src/gui-host/server.mts';
import { createScheduledReportEmailHook } from '../src/schedule/report-email.mts';
import { dailyHttpCase, dailyHttpWorkspace } from './fixtures/daily-http-workspace.mjs';

const eventFor = (record) => ({
  event: 'daily-brief',
  role: 'scheduled-worker',
  edition: 'evening',
  occurrence: record
});
const secret = 'fixture-sensitive-credential';
const request = '【晚报】Private fixture input marker';
const model = 'synthetic-brief';
const recipient = 'private-fixture-recipient@example.invalid';
const answer = 'Private fixture original answer marker';
const replyBody = 'Private fixture provider error marker';
const relayReceipt = 'private-fixture-relay-receipt';
const thrown = 'Private fixture transport exception marker';
const binding = { watchId: 'w' + 'f'.repeat(24), date: '2027-01-05' };
const env = {
  ETF_GUI_PROVIDER_KEY: secret,
  ETF_GUI_DAILY_AUTORUN: '1',
  ETF_GUI_DAILY_WATCH_SKILL: 'daily-watch-brief'
};
const liveConfig = {
  gateway: {
    provider: 'opencode-go-owner',
    endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    model,
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 1 }
};
const at = (date, time) => Date.parse(date + 'T' + time + ':00+08:00');

test('Daily Brief diagnostics are allowlisted, scope-bound and do not use raw values', () => {
  const lines = [];
  const open = (slot = binding, label = '晚报', key = model) =>
    dailyBriefDiagnostics(slot, label, 'scheduled-worker', key, (line) => lines.push(line));
  const first = open();
  first.claimed();
  assert.equal(open(binding, request), undefined);
  first.observeTransport({ type: 'model-transport', status: 'http-error', code: replyBody });
  first.observeTransport({
    type: 'model-transport',
    status: 'http-error',
    code: 'PROVIDER_HTTP_401',
    model,
    body: replyBody,
    credential: secret
  });
  first.generation('failed', 'no-canonical-report');
  first.notAttempted('generation-not-completed');
  open().primaryDelivery('unknown', 1);
  open().primaryDelivery('unknown');
  open().primaryDelivery('accepted', 1);
  open().primaryDelivery(replyBody);
  open({ ...binding, date: '2027-01-06' }).claimed();
  open(binding, '晚报', 'https://private.example.com').observeTransport({
    type: 'model-transport',
    status: 'response-error',
    code: 'OPENAI_RESPONSES_HTTP_401',
    model: 'https://private.example.com'
  });

  const events = lines.map(JSON.parse);
  const id = events[0].occurrence;
  assert.match(id, /^[a-f0-9]{24}$/);
  assert.deepEqual(
    events.slice(0, 8),
    [
      { stage: 'schedule', status: 'claimed' },
      {
        stage: 'model',
        status: 'provider-rejected',
        reason: 'provider-http-rejected',
        httpStatus: 401,
        model
      },
      { stage: 'generation', status: 'failed', original: 'no-canonical-report' },
      { stage: 'delivery', status: 'not-attempted', reason: 'generation-not-completed' },
      { stage: 'delivery', status: 'attempted-unknown' },
      { stage: 'delivery', status: 'unknown' },
      { stage: 'delivery', status: 'relay-accepted' },
      { stage: 'delivery', status: 'unavailable' }
    ].map((e) => ({ ...eventFor(id), ...e }))
  );
  assert.notEqual(events[8].occurrence, id);
  assert.equal(events[9].httpStatus, 401);
  assert.equal('model' in events[9], false);
  const blank = lines.join('');
  for (const marker of [binding.watchId, binding.date, recipient, replyBody, secret, 'expired'])
    assert.equal(blank.includes(marker), false, marker);
  assert.doesNotThrow(() =>
    dailyBriefDiagnostics(binding, '晚报', 'combined', model, () => {
      throw Error(thrown);
    }).claimed()
  );
});

test('worker checks use Beijing time, bounded repetition and closed phase/reason values', () => {
  const events = [];
  let now = at('2027-01-05', '19:59');
  const diagnostics = dailyBriefSchedulerDiagnostics(
    'scheduled-worker',
    () => now,
    (line) => events.push(JSON.parse(line))
  );
  for (let i = 0; i < 100; i++) diagnostics.noClaim();
  diagnostics.skipped('fence-unavailable');
  diagnostics.skipped('fence-unavailable');
  diagnostics.failed('claim');
  diagnostics.failed('claim');
  diagnostics.skipped(secret);
  diagnostics.failed(thrown);
  now = at('2027-01-05', '20:00');
  diagnostics.noClaim();
  assert.deepEqual(
    events,
    [
      { beijingMinute: '2027-01-05T19:59', status: 'no-claim' },
      { beijingMinute: '2027-01-05T19:59', status: 'skipped', reason: 'fence-unavailable' },
      { beijingMinute: '2027-01-05T19:59', status: 'failed', phase: 'claim' },
      { beijingMinute: '2027-01-05T20:00', status: 'no-claim' }
    ].map((line) => ({ event: 'daily-brief-scheduler', role: 'scheduled-worker', ...line }))
  );
  assert.doesNotThrow(() =>
    dailyBriefSchedulerDiagnostics(
      'scheduled-worker',
      () => now,
      () => {
        throw Error(thrown);
      }
    ).noClaim()
  );
});

test('claims expose only a validated ledger slot, not an off-day or untrusted timestamp', () => {
  const events = [];
  const diagnostics = dailyBriefDiagnostics(
    binding,
    '晚报',
    'scheduled-worker',
    undefined,
    (line) => events.push(JSON.parse(line))
  );
  diagnostics.claimed('2027-01-05T12:00:00.000Z');
  diagnostics.claimed('2027-01-04T12:00:00.000Z');
  diagnostics.claimed(thrown);
  assert.deepEqual(
    events.map(({ beijingSlot }) => beijingSlot),
    ['2027-01-05T20:00', undefined, undefined]
  );
  assert.equal(new Set(events.map(({ occurrence }) => occurrence)).size, 1);
});

async function prepareBrief(t, postgres, name, fetchImpl, transport, noMailCutover = false) {
  const fixtureEnv = { ...env, ETF_GUI_PROVIDER_KEY: secret + '-' + name };
  const workspace = await dailyHttpWorkspace(t, {
    postgres,
    env: fixtureEnv,
    liveConfig,
    prefix: 'daily-brief-diagnostics-' + name
  });
  let now = at('2027-01-05', '19:59');
  let calls = 0;
  const sends = [];
  const events = [];
  const sweeps = [];
  const write = fs.write.bind(fs);
  t.mock.method(fs, 'write', (fd, line, ...rest) => {
    if (fd === 2 && typeof line === 'string' && line.startsWith('{"event":"daily-brief",')) {
      events.push(JSON.parse(line));
      // Simulate an asynchronous broken log sink without changing the original relay.
      queueMicrotask(() =>
        rest[0](name === 'unknown' ? Object.assign(new Error(thrown), { code: 'EPIPE' }) : null)
      );
      return;
    }
    if (
      fd === 2 &&
      typeof line === 'string' &&
      line.startsWith('{"event":"daily-brief-scheduler",')
    ) {
      sweeps.push(JSON.parse(line));
      queueMicrotask(() => rest[0](null));
      return;
    }
    return write(fd, line, ...rest);
  });
  const options = {
    projectDir: workspace.projectDir,
    liveConfig,
    env: fixtureEnv,
    dailyClock: () => now,
    async fetchImpl() {
      calls++;
      return fetchImpl();
    },
    onDailyCompleted: createScheduledReportEmailHook({
      resolveConfirmedDestination: () => ({
        address: recipient,
        version: 'fixture-confirmation',
        enabled: true,
        verified: true
      }),
      transport({ to, text }) {
        sends.push({ to, text });
        return transport();
      }
    })
  };
  const web = await workspace.launch({ ...options, processRole: 'web' });
  const state = await web.daily();
  assert.equal(
    (
      await web.post('/api/daily-watch', {
        question: request,
        localTime: '20:00',
        enabled: true,
        emailEnabled: !noMailCutover,
        ...(!noMailCutover ? { emailConsentToken: state.emailConsentToken } : {})
      })
    ).status,
    201
  );
  const workers = [];
  t.after(() => Promise.all(workers.map((worker) => worker.close())));
  const open = async () => {
    const worker = await startLocalScheduledWorker(options);
    workers.push(worker);
    return worker;
  };
  let worker = await open();
  if (noMailCutover) {
    await worker.sweepDaily();
    const [watch] = (await web.daily()).items;
    assert.equal(watch.enabled, true);
    assert.equal(watch.localTime, '20:00');
    assert.deepEqual(watch.history, []);
    assert.equal(calls, 0);
    assert.deepEqual(sweeps, [
      {
        event: 'daily-brief-scheduler',
        role: 'scheduled-worker',
        beijingMinute: '2027-01-05T19:59',
        status: 'no-claim'
      }
    ]);
    await worker.close();
    worker = await open();
  }
  now = at('2027-01-05', '20:00');
  await web.sweepDaily();
  assert.equal(calls, 0);
  assert.deepEqual(events, []);
  await worker.sweepDaily();
  const row = (await web.daily()).items[0].history[0];
  let bodyPath, original;
  if (noMailCutover) {
    bodyPath = '/api/conversations/' + row.conversationId + '/messages/' + row.messageId + '/body';
    const response = await web.get(bodyPath);
    assert.equal(response.status, 200);
    original = await response.json();
    assert.equal(original.body.text, answer);
    assert.equal(original.body.sha256, createHash('sha256').update(answer).digest('hex'));
    await web.close();
  }
  const count = [events.length, calls, sends.length];
  await worker.close();
  await (await open()).sweepDaily();
  assert.deepEqual([events.length, calls, sends.length], count, 'A cold sweep does not replay');
  if (noMailCutover) {
    const coldWeb = await workspace.launch({ ...options, processRole: 'web' });
    const [{ history }] = (await coldWeb.daily()).items;
    assert.deepEqual(history, [row]);
    const response = await coldWeb.get(bodyPath);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), original);
  }
  for (const marker of [
    request,
    replyBody,
    recipient,
    answer,
    relayReceipt,
    thrown,
    secret,
    row.conversationId,
    row.messageId,
    row.runId,
    'expired'
  ]) {
    assert.equal(JSON.stringify([...events, ...sweeps]).includes(marker), false, marker);
  }
  assert.equal(new Set(events.map(({ occurrence }) => occurrence)).size, 1);
  return { row, calls, sends, events };
}

dailyHttpCase(
  'scheduled 401 logs a claim and approved model rejection, without a canonical report or email',
  async (t, postgres) => {
    const { row, calls, sends, events } = await prepareBrief(
      t,
      postgres,
      'rejected',
      () => new Response(replyBody, { status: 401 }),
      () => assert.fail('Provider rejection must not call the relay')
    );
    assert.deepEqual([calls, sends.length], [1, 0]);
    assert.equal(row.status, 'failed');
    assert.deepEqual(
      events,
      [
        { stage: 'schedule', status: 'claimed', beijingSlot: '2027-01-05T20:00' },
        {
          stage: 'model',
          status: 'provider-rejected',
          reason: 'provider-http-rejected',
          httpStatus: 401,
          model
        },
        { stage: 'generation', status: 'failed', original: 'no-canonical-report' },
        { stage: 'delivery', status: 'not-attempted', reason: 'generation-not-completed' }
      ].map((event) => ({ ...eventFor(events[0]?.occurrence), ...event }))
    );
  }
);

for (const [mode, status, transport, logStatus] of [
  [
    'accepted',
    'accepted',
    () => ({ status: 'accepted', receiptId: relayReceipt }),
    'relay-accepted'
  ],
  [
    'unknown',
    'unknown',
    () => {
      throw Error(thrown);
    },
    'attempted-unknown'
  ]
]) {
  dailyHttpCase(
    'scheduled delivery preserves ' + logStatus + ' without replay',
    async (t, postgres) => {
      const { row, calls, sends, events } = await prepareBrief(
        t,
        postgres,
        mode,
        () =>
          Response.json({
            choices: [{ message: { role: 'assistant', content: answer }, finish_reason: 'stop' }]
          }),
        transport
      );
      assert.deepEqual([calls, sends.length], [1, 1]);
      assert.equal(row.status, 'completed');
      assert.equal(row.emailStatus, status);
      assert.deepEqual(
        events,
        [
          { stage: 'schedule', status: 'claimed', beijingSlot: '2027-01-05T20:00' },
          { stage: 'generation', status: 'completed', original: 'receipt-present' },
          { stage: 'delivery', status: logStatus }
        ].map((event) => ({ ...eventFor(events[0]?.occurrence), ...event }))
      );
      assert.equal(sends[0].to, recipient);
      assert.match(sends[0].text, /Private fixture original answer marker/);
    }
  );
}

dailyHttpCase(
  'a no-mail evening brief survives cutover and its original remains readable after restart',
  async (t, postgres) => {
    const { row, calls, sends, events } = await prepareBrief(
      t,
      postgres,
      'no-mail-cutover',
      () =>
        Response.json({
          choices: [{ message: { role: 'assistant', content: answer }, finish_reason: 'stop' }]
        }),
      () => assert.fail('No-mail cutover must not call the relay'),
      true
    );
    assert.deepEqual([calls, sends.length], [1, 0]);
    assert.ok(row.runId);
    assert.deepEqual([row.status, row.emailStatus], ['completed', 'off']);
    assert.deepEqual(
      events,
      [
        { stage: 'schedule', status: 'claimed', beijingSlot: '2027-01-05T20:00' },
        { stage: 'generation', status: 'completed', original: 'receipt-present' },
        { stage: 'delivery', status: 'not-attempted', reason: 'primary-email-off' }
      ].map((event) => ({ ...eventFor(events[0]?.occurrence), ...event }))
    );
  }
);
