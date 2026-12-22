import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { DAILY_TIME_ZONE } from './daily-watch.mts';

type Identity = { watchId: string; date: string };
type Role = 'combined' | 'scheduled-worker';
const skipReasons = [
  'sweep-active',
  'fence-unavailable',
  'worker-capacity',
  'configuration-changed',
  'trial-approval-unavailable'
] as const;
const sweepPhases = [
  'lease',
  'pending-runs',
  'pending-mail',
  'configuration',
  'trial-approval',
  'claim',
  'after-claim'
] as const;
export type DailySweepPhase = (typeof sweepPhases)[number];
type SweepCheck =
  | { status: 'no-claim' }
  | { status: 'skipped'; reason: (typeof skipReasons)[number] }
  | { status: 'failed'; phase: DailySweepPhase };

// Derive the suppression key from the same fields the operator sees.
function sweepKey(check: SweepCheck) {
  switch (check.status) {
    case 'no-claim':
      return check.status;
    case 'skipped':
      return 'skip:' + check.reason;
    case 'failed':
      return 'failure:' + check.phase;
  }
}

const beijingClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: DAILY_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});

function beijingMinute(time: number) {
  return beijingClock.format(time).replace(' ', 'T');
}
type Generation = 'completed' | 'failed' | 'cancelled' | 'unknown';
type Original = 'receipt-present' | 'no-canonical-report' | 'unknown';
type NotAttempted = 'generation-not-completed' | 'primary-email-off' | 'primary-email-unconfigured';

// Serialize at most this small queue of already-projected lines. Raw fd
// writes report failure through the callback, not a process stream's error
// event. A blocked/broken stderr may drop diagnostics but does not delay work.
const pending: string[] = [];
let writing = false;
function drain() {
  if (writing) return;
  const line = pending.shift();
  if (!line) return;
  writing = true;
  const finished = () => {
    writing = false;
    drain();
  };
  try {
    fs.write(2, line, finished);
  } catch {
    finished();
  }
}
function writeDiagnostic(line: string) {
  if (pending.length < 16) pending.push(line);
  drain();
}

// This is evidence that the Worker reached a check, not proof that a Watch
// was due. Keep the summary independent of the ledger and the occurrence log.
export function dailyBriefSchedulerDiagnostics(
  role: Role,
  now: () => number,
  write = writeDiagnostic
) {
  let window = -Infinity;
  const seen = new Set<string>();
  const emit = (fields: SweepCheck) => {
    try {
      const time = now();
      if (!Number.isFinite(time)) return;
      const bucket = Math.floor(time / 900_000);
      if (window !== bucket) {
        window = bucket;
        seen.clear();
      }
      const key = sweepKey(fields);
      if (seen.has(key)) return;
      seen.add(key);
      write(
        JSON.stringify({
          event: 'daily-brief-scheduler',
          role,
          beijingMinute: beijingMinute(time),
          ...fields
        }) + '\n'
      );
    } catch {
      // Logging cannot block the sweep, or change its result or error.
    }
  };
  return {
    noClaim() {
      emit({ status: 'no-claim' });
    },
    skipped(reason: (typeof skipReasons)[number]) {
      if (skipReasons.includes(reason)) emit({ status: 'skipped', reason });
    },
    failed(phase: DailySweepPhase) {
      if (sweepPhases.includes(phase)) emit({ status: 'failed', phase });
    }
  };
}

function approvedModelId(value: string | undefined) {
  return value && /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,95}$/u.test(value) && !value.includes('://')
    ? value
    : undefined;
}

// This projects existing scheduler, Run, model-transport and outbox evidence.
// Its only sink is the local Worker stderr. It never grants or changes a state.
export function dailyBriefDiagnostics(
  { watchId, date }: Identity,
  label: unknown,
  role: Role,
  approvedModel?: string,
  write = writeDiagnostic
) {
  if (label !== '早报' && label !== '晚报') return;
  const occurrence = createHash('sha256')
    .update(JSON.stringify(['daily-brief-diagnostic@1', watchId, date]))
    .digest('hex')
    .slice(0, 24);
  const edition = label === '早报' ? 'morning' : 'evening';
  const model = approvedModelId(approvedModel);
  const emit = (event: object) => {
    try {
      write(JSON.stringify({ event: 'daily-brief', role, edition, occurrence, ...event }) + '\n');
    } catch {
      // A diagnostic sink failure cannot settle or dispatch an occurrence.
    }
  };
  return {
    claimed(scheduledAt?: string) {
      let beijingSlot: string | undefined;
      if (scheduledAt && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/u.test(scheduledAt)) {
        const time = Date.parse(scheduledAt);
        if (Number.isFinite(time) && new Date(time).toISOString() === scheduledAt) {
          const minute = beijingMinute(time);
          if (minute.startsWith(date + 'T')) beijingSlot = minute;
        }
      }
      emit({
        stage: 'schedule',
        status: 'claimed',
        ...(beijingSlot ? { beijingSlot } : {})
      });
    },
    observeTransport(fact: unknown) {
      if (
        typeof fact !== 'object' ||
        fact === null ||
        !('type' in fact) ||
        fact.type !== 'model-transport'
      )
        return;
      if (!('status' in fact) || (fact.status !== 'http-error' && fact.status !== 'response-error'))
        return;
      if (!('code' in fact) || typeof fact.code !== 'string') return;
      const match = /^(?:PROVIDER_HTTP_|OPENAI_RESPONSES_HTTP_)([45]\d{2})$/u.exec(fact.code);
      if (!match) return;
      emit({
        stage: 'model',
        status: 'provider-rejected',
        reason: 'provider-http-rejected',
        httpStatus: Number(match[1]),
        ...(model && 'model' in fact && fact.model === model ? { model } : {})
      });
    },
    generation(status: Generation, original: Original) {
      emit({ stage: 'generation', status, original });
    },
    notAttempted(reason: NotAttempted) {
      emit({ stage: 'delivery', status: 'not-attempted', reason });
    },
    primaryDelivery(outcome: string, attempts?: number) {
      const status =
        outcome === 'accepted'
          ? 'relay-accepted'
          : outcome === 'not-dispatched'
            ? 'not-dispatched'
            : outcome === 'unknown' &&
                typeof attempts === 'number' &&
                Number.isSafeInteger(attempts) &&
                attempts > 0
              ? 'attempted-unknown'
              : outcome === 'unknown'
                ? 'unknown'
                : 'unavailable';
      emit({ stage: 'delivery', status });
    }
  };
}
