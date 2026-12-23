import { readTimeline } from '../runtime/observe.mts';

// Rows originate from fixture-run.json; validate the projected identity before reading a directory.
type Run = Partial<
  Record<'status' | 'runId' | 'rootId' | 'directory' | 'code' | 'toolsDispatched', unknown>
>;
type Events = Awaited<ReturnType<typeof readTimeline>>['entries'];
type Reader = (directory: string) => Promise<{ entries: Events }>;
type Timeline =
  | { status: 'not-run' }
  | {
      status: 'unavailable';
      code: 'RUN_IDENTITY_UNAVAILABLE' | 'RUN_LOG_MISSING' | 'RUN_LOG_UNREADABLE';
    }
  | { status: 'mismatch'; code: 'TIMELINE_RUN_MISMATCH' | 'TIMELINE_OUTCOME_MISMATCH' }
  | { status: 'incomplete'; code: 'TIMELINE_INCOMPLETE'; events: Events }
  | { status: 'available'; events: Events };

export const isEvalIdentity = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(value);

export async function readEvalTimeline(
  run: Run | undefined | null,
  reader: Reader = readTimeline
): Promise<Timeline> {
  if (run?.status === 'not-run') return { status: 'not-run' };
  if (
    !run ||
    !isEvalIdentity(run.runId) ||
    !isEvalIdentity(run.rootId) ||
    typeof run.directory !== 'string'
  ) {
    return { status: 'unavailable', code: 'RUN_IDENTITY_UNAVAILABLE' };
  }
  let events: Events;
  try {
    events = (await reader(run.directory)).entries;
  } catch (error) {
    return {
      status: 'unavailable',
      code:
        typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
          ? 'RUN_LOG_MISSING'
          : 'RUN_LOG_UNREADABLE'
    };
  }
  if (events.some((event) => event.runId !== run.runId || event.rootId !== run.rootId)) {
    return { status: 'mismatch', code: 'TIMELINE_RUN_MISMATCH' };
  }
  const end = events.at(-1);
  const complete =
    events[0]?.type === 'run_started' &&
    end?.type === 'run_finished' &&
    end.settlementPhase === 'pre-settlement' &&
    end.terminalAuthority === 'Runtime.return' &&
    events.every((event, index) => event.sequence === index + 1) &&
    events.filter((event) => event.type === 'run_finished').length === 1;
  if (
    complete &&
    (end.status !== run.status ||
      end.code !== (run.code ?? null) ||
      end.toolsDispatched !== run.toolsDispatched)
  ) {
    return { status: 'mismatch', code: 'TIMELINE_OUTCOME_MISMATCH' };
  }
  return complete
    ? { status: 'available', events }
    : { status: 'incomplete', code: 'TIMELINE_INCOMPLETE', events };
}
