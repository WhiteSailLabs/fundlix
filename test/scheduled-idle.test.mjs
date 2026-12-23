import assert from 'node:assert/strict';
import test from 'node:test';
import { registerScheduledIdleTask, scheduledIdleTask } from '../src/gui-host/scheduled-idle.mts';

test('idle work is opt-in, fenced, single-flight and drained before lease release', async () => {
  const ac = new AbortController();
  let leader = true,
    free = true,
    started = 0,
    access;
  const open = () =>
    scheduledIdleTask(
      async () => leader,
      () => free,
      ac.signal
    );
  assert.equal(open(), undefined);
  const begin = Promise.withResolvers(),
    done = Promise.withResolvers();
  const task = async (eligible) => {
    started++;
    access = eligible;
    begin.resolve();
    await done.promise;
  };
  registerScheduledIdleTask(task);
  assert.throws(() => registerScheduledIdleTask(task));
  const hook = open();
  leader = false;
  hook.tick([]);
  await hook.drain();
  leader = true;
  free = false;
  hook.tick([]);
  await hook.drain();
  free = true;
  hook.tick([Promise.reject(new Error())]);
  await hook.drain();
  const pending = Promise.withResolvers();
  hook.tick([pending.promise]);
  await Promise.resolve();
  assert.equal(started, 0);
  pending.resolve();
  await begin.promise;
  assert.equal(await access(), true);
  hook.tick([]);
  assert.equal(started, 1);
  leader = false;
  assert.equal(await access(), false);
  leader = true;
  ac.abort();
  assert.equal(await access(), false);
  done.resolve();
  await hook.drain();
  hook.tick([]);
  assert.equal(started, 1);
  assert.equal(hook.drain(), undefined);
});
