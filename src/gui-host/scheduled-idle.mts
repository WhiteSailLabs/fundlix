// Optional in-process extension for the split worker. No timer, user-supplied
// module name, HTTP endpoint or background dispatch outside a leased sweep.
type Eligible = () => Promise<boolean>;
type Task = (eligible: Eligible) => Promise<void>;
let installed: Task | undefined;

export function registerScheduledIdleTask(task: Task) {
  if (installed || typeof task !== 'function') throw new Error('INVALID_SCHEDULED_IDLE_TASK');
  installed = task;
}

export function scheduledIdleTask(held: Eligible, idle: () => boolean, signal: AbortSignal) {
  const task = installed;
  if (!task) return;
  let flight: Promise<void> | undefined;
  return {
    tick(ordinary: Promise<unknown>[]) {
      if (flight || signal.aborted) return;
      let active = true;
      const eligible = async () =>
        active &&
        !signal.aborted &&
        idle() &&
        (await held()) &&
        active &&
        !signal.aborted &&
        idle();
      flight = Promise.allSettled(ordinary)
        .then(async (results) => {
          if (results.every((r) => r.status === 'fulfilled') && (await eligible()))
            await task(eligible);
        })
        .catch(() => {
          process.stderr.write('SCHEDULED_IDLE_TASK_FAILED\n');
        })
        .finally(() => {
          active = false;
          flight = undefined;
        });
    },
    drain: () => flight
  };
}
