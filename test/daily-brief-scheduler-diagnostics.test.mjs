import assert from 'node:assert/strict';
import test from 'node:test';
import { dailyBriefSchedulerDiagnostics } from '../src/gui-host/daily-brief-diagnostics.mts';

test('an empty sweep and separate failures remain visible in the same window', () => {
  const events = [];
  const log = dailyBriefSchedulerDiagnostics(
    'scheduled-worker',
    () => Date.parse('2027-01-05T12:02:00Z'),
    (line) => events.push(JSON.parse(line))
  );
  for (let i = 0; i < 2; i++) {
    log.noClaim();
    log.failed('pending-mail');
    log.failed('claim');
  }

  const sweep = {
    event: 'daily-brief-scheduler',
    role: 'scheduled-worker',
    beijingMinute: '2027-01-05T20:02'
  };
  assert.deepEqual(events, [
    { ...sweep, status: 'no-claim' },
    { ...sweep, status: 'failed', phase: 'pending-mail' },
    { ...sweep, status: 'failed', phase: 'claim' }
  ]);
});

test('a broken diagnostic sink cannot block reporting a later phase', () => {
  const events = [];
  let attempts = 0;
  const log = dailyBriefSchedulerDiagnostics(
    'combined',
    () => Date.parse('2027-01-05T12:02:00Z'),
    (line) => {
      if (++attempts === 1) throw new Error('sink unavailable');
      events.push(JSON.parse(line));
    }
  );
  assert.doesNotThrow(() => log.failed('pending-mail'));
  log.failed('configuration');
  assert.equal(attempts, 2);
  assert.deepEqual(events, [
    {
      event: 'daily-brief-scheduler',
      role: 'combined',
      beijingMinute: '2027-01-05T20:02',
      status: 'failed',
      phase: 'configuration'
    }
  ]);
});
