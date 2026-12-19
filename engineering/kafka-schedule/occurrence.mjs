// Only local, already confirmed fixture schedules enter this adapter.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { openSession } from '../../src/session/owner.mts';
import { SCHEDULE_PROFILE, scheduleRunId } from '../../src/schedule/schedule.mts';
import { scheduleDemoOptions } from '../../src/schedule-demo.mjs';
import { confirmScheduledRun, materializeScheduledRun } from '../../src/composition/runtime.mts';
import { workRun } from '../../src/runtime/worker.mts';
import { progressEvents } from '../../src/conversation/progress-events.mts';

const [action, directory, instant] = process.argv.slice(2);
const due = Number(instant);
assert.ok(['confirm', 'consume'].includes(action) && Number.isSafeInteger(due));
const schedule = {
  scheduleId: 'lab-synthetic',
  definitionRevision: 1,
  scheduledInstant: new Date(due).toISOString(),
  timeZone: 'UTC',
  maxLatenessMs: 600000
};
const runId = scheduleRunId(schedule);
const store = await openSession({
  directory,
  profile: SCHEDULE_PROFILE,
  ...(action === 'confirm' ? { clock: () => due - 1000 } : { existingOnly: true })
});
try {
  const options = await scheduleDemoOptions(store);
  assert.equal(options.gateway.mode, 'fixture');
  if (action === 'confirm') {
    const { reference } = await confirmScheduledRun(options, schedule);
    console.log(JSON.stringify({ schema: 'fundlix-schedule-wake@1', runId, reference }));
  } else {
    const before = store.inspectSchedule(JSON.parse(process.argv[5]));
    assert.deepEqual(before.envelope.schedule, schedule);
    let calls = 0;
    if (!before.run) {
      const occurrence = await materializeScheduledRun(options, before.reference);
      assert.equal(occurrence.runId, runId);
      assert.equal(occurrence.state, 'materialized');
      const next = options.gateway.next;
      options.gateway.next = async (input) => {
        calls++;
        return next(input);
      };
      await workRun({ ...options, durable: { ...options.durable, runId } });
    }
    // A materialized but unsettled attempt is never retried on Kafka redelivery.
    const state = store.inspectSchedule(before.reference);
    assert.equal(state.runId, runId);
    assert.equal(state.run.status, 'completed', 'unsettled: require explicit owner recovery');
    const publication = store.publication(runId);
    assert.ok(publication?.receipt);
    const db = new DatabaseSync(join(directory, 'session.sqlite'), { readOnly: true });
    try {
      for (const table of ['runs', 'publication_versions', 'publication_events']) {
        assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 1);
      }
      const progress = progressEvents(runId, state.run.rootId, [
        { code: 'published', label: 'Synthetic report published' }
      ]);
      console.log(
        JSON.stringify({
          runId,
          calls,
          progress,
          usage: state.run.rootUsage,
          report: db.prepare('SELECT payload_hash FROM publication_versions').get().payload_hash
        })
      );
    } finally {
      db.close();
    }
  }
} finally {
  store.close();
}
