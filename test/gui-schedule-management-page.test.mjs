import assert from 'node:assert/strict';
import test from 'node:test';
import {
  scheduleFromChat,
  scheduleRows,
  readScheduleManagement
} from '../dist/browser/schedule-management-page.mjs';

test('management has readable status, schedule and last execution for different task kinds', () => {
  const rows = scheduleRows({
    schemaVersion: 'schedule-management-view@1',
    items: [
      {
        kind: 'daily-watch',
        id: 'watch-1',
        title: '复核基金日报',
        state: 'enabled',
        localTime: '08:00',
        timeZone: 'Asia/Shanghai',
        latest: { date: '2026-12-10', state: 'completed' },
        capabilities: { edit: true }
      },
      { kind: 'daily-digest', id: 'digest', state: 'needs-review' }
    ]
  });
  assert.equal(rows[0].title, '复核基金日报');
  assert.equal(rows[0].stateLabel, '已启用');
  assert.equal(rows[0].stateTone, 'positive');
  assert.equal(rows[0].lastRunTone, 'positive');
  assert.equal(rows[0].when, '08:00 · 北京时间');
  assert.equal(rows[0].lastRun, '2026-12-10 · 已完成');
  assert.equal(rows[0].capabilities.edit, true);
  assert.equal(rows[1].title, '邮件摘要');
  assert.equal(rows[1].lastRun, '还没有执行记录');
  assert.equal(rows[1].stateTone, 'attention');
  assert.equal(rows[1].lastRunTone, 'neutral');
});

test('configuration and latest execution use independent status tones; unknown never looks positive', () => {
  const states = [
    ['enabled', 'positive'],
    ['completed', 'positive'],
    ['confirmed', 'progress'],
    ['running', 'progress'],
    ['submitted', 'progress'],
    ['paused', 'neutral'],
    ['cancelled', 'neutral'],
    ['needs-review', 'attention'],
    ['autorun-off', 'attention'],
    ['delivery-unavailable', 'attention'],
    ['missed', 'error'],
    ['failed', 'error'],
    ['new-state', 'neutral']
  ];
  const rows = scheduleRows({
    schemaVersion: 'schedule-management-view@1',
    items: states.map(([state], i) => ({
      kind: 'daily-watch',
      id: String(i),
      state,
      latest: { date: '2026-12-10', state: 'failed' }
    }))
  });
  assert.deepEqual(
    rows.map((row) => row.stateTone),
    states.map(([, tone]) => tone)
  );
  assert.equal(rows[0].stateLabel, '已启用');
  assert.equal(rows[0].lastRun, '2026-12-10 · 未完成');
  assert.equal(rows[0].lastRunTone, 'error');
  assert.equal(rows.at(-1).stateLabel, '等待更新');
});

test('one-time tasks show a dated execution only when the account read model supplies one', () => {
  const once = { kind: 'once', id: 'synthetic-once', state: 'completed' };
  const [finished, waiting] = scheduleRows({
    schemaVersion: 'schedule-management-view@1',
    items: [
      { ...once, latest: { date: '2027-03-04', state: 'completed' } },
      { ...once, id: 'synthetic-next', state: 'confirmed' }
    ]
  });
  assert.equal(finished.lastRun, '2027-03-04 · 已完成');
  assert.equal(waiting.lastRun, '还没有执行记录');
});

test('digest history tells transport acceptance from inbox delivery and keeps configuration independent', () => {
  const statuses = {
    pending: ['邮件待处理', 'progress'],
    accepted: ['邮件服务已接收，尚未核实送达', 'progress'],
    'not-dispatched': ['邮件未发出', 'error'],
    unknown: ['发送结果未知，不会自动重发', 'attention'],
    unavailable: ['无可发送的正文', 'attention'],
    empty: ['没有纳入摘要的追踪', 'neutral'],
    future: ['等待更新', 'neutral']
  };
  for (const [state, [label, tone]] of Object.entries(statuses)) {
    const [digest, watch] = scheduleRows({
      schemaVersion: 'schedule-management-view@1',
      items: ['daily-digest', 'daily-watch'].map((kind) => ({
        id: kind,
        kind,
        state: 'paused',
        latest: { date: '2026-12-09', state }
      }))
    });
    assert.equal(digest.lastRun, '2026-12-09 · ' + label);
    assert.equal(digest.lastRunTone, tone);
    assert.equal(digest.stateLabel, '已暂停');
    assert.equal(digest.stateTone, 'neutral');
    assert.doesNotMatch(watch.lastRun, /邮件|收件箱/);
    assert.doesNotMatch(digest.lastRun, /已送达/);
  }
});

test('scheduled instants use the task timezone; wall times and unspecified zones are not converted', () => {
  const when = (fields) =>
    scheduleRows({
      schemaVersion: 'schedule-management-view@1',
      items: [{ kind: 'once', id: 'fixture', state: 'confirmed', ...fields }]
    })[0].when;
  const instant = '2026-12-31T17:20:30.000Z';
  assert.equal(
    when({ scheduledAt: instant, timeZone: 'Asia/Shanghai' }),
    '2027-01-01 01:20:30 · 北京时间'
  );
  assert.equal(when({ scheduledAt: instant, timeZone: 'UTC' }), '2026-12-31 17:20:30 · UTC');
  assert.equal(
    when({ scheduledAt: '2026-07-01T12:00:00Z', timeZone: 'America/New_York' }),
    '2026-07-01 08:00:00 · America/New_York'
  );
  assert.equal(
    when({ scheduledAt: '2026-12-01T12:00:00Z', timeZone: 'America/New_York' }),
    '2026-12-01 07:00:00 · America/New_York'
  );
  assert.equal(
    when({ scheduledAt: '2026-12-22 08:00', timeZone: 'Asia/Shanghai' }),
    '2026-12-22 08:00 · 北京时间'
  );
  assert.equal(when({ scheduledAt: instant }), instant);
  assert.equal(when({ scheduledAt: instant, timeZone: 'invalid/zone' }), instant);
  assert.equal(when({ scheduledAt: 'bad', timeZone: 'UTC' }), 'bad · UTC');
});

test('unavailable data cannot look like an authoritative empty list', () => {
  assert.throws(() => scheduleRows({ error: 'SCHEDULE_MANAGEMENT_UNAVAILABLE' }));
  assert.throws(() => scheduleRows({ schemaVersion: 'schedule-management-view@1' }));
  assert.deepEqual(scheduleRows({ schemaVersion: 'schedule-management-view@1', items: [] }), []);
});

test('reads the required list first before opening a competing details connection', async () => {
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const calls = [];
  const result = readScheduleManagement({
    readMain: async () => {
      calls.push('main');
      await held;
      return { items: [{ kind: 'daily-watch', id: 'watch' }] };
    },
    readDetails: async () => {
      calls.push('details');
      return {
        items: [{ id: 'watch', question: '合成追踪' }],
        digest: { available: true }
      };
    }
  });
  await Promise.resolve();
  assert.deepEqual(calls, ['main']);
  release();
  const projection = await result;
  assert.deepEqual(calls, ['main', 'details']);
  assert.equal(projection.data.items[0].title, '合成追踪');
  assert.equal(projection.digestAvailable, true);
});

test('failed, stale or unavailable details cannot erase the verified required list', async () => {
  const data = { items: [{ kind: 'daily-watch', id: 'watch' }] };
  const result = await readScheduleManagement({
    readMain: async () => data,
    readDetails: async () => {
      throw Error('fixture details unavailable');
    }
  });
  assert.deepEqual(result, {
    data: { ...data, detailsUnavailable: true },
    digestAvailable: false
  });
  assert.deepEqual(
    await readScheduleManagement({
      readMain: async () => data,
      readDetails: () => assert.fail('stale tab'),
      isCurrent: () => false
    }),
    { data, digestAvailable: false }
  );
  await assert.rejects(
    readScheduleManagement({
      readMain: async () => {
        throw Error('authoritative list unavailable');
      },
      readDetails: () => assert.fail('redundant detail fetch')
    }),
    /authoritative list unavailable/
  );
});

test('chat scheduling resolves Beijing time without turning a one-time request into daily execution', () => {
  const now = Date.parse('2026-12-31T17:30:00+08:00');
  assert.deepEqual(scheduleFromChat('创建定时任务6pm告诉我 1+1等于多少', now), {
    localTime: '18:00',
    onceOn: '2026-12-31',
    question: '1+1等于多少'
  });
  assert.deepEqual(scheduleFromChat('设置定时任务 每天下午6点半 提醒我复盘', now), {
    localTime: '18:30',
    question: '复盘'
  });
  assert.equal(scheduleFromChat('创建定时任务 9:30 看新闻', now).onceOn, '2027-01-01');
  for (const text of [
    '怎么创建定时任务',
    '创建定时任务25:00回答问题',
    '创建定时任务下午6点提醒我',
    '创建定时任务 18:70 告诉我新闻',
    '今天发生了什么事情'
  ])
    assert.equal(scheduleFromChat(text, now), undefined);
});
