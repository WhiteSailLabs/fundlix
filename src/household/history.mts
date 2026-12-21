import type { PostgresTransaction } from '../postgres/async-transaction.mts';

export const maxHouseholdEvents = 8192;
type Code = 'DENIED' | 'REVOKED' | 'UNAVAILABLE' | 'CONFLICT' | 'INVALID' | 'CAPACITY';
export function householdError(code: Code, message: string) {
  return Object.assign(new Error(message), { code: 'HOUSEHOLD_' + code });
}

export function householdHttpStatus(error: unknown) {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  if (code === 'HOUSEHOLD_REVOKED') return 410;
  if (
    code === 'HOUSEHOLD_UNAVAILABLE' ||
    code === 'HOUSEHOLD_CAPACITY' ||
    (typeof code === 'string' && code.startsWith('POSTGRES_'))
  )
    return 503;
  if (code === 'HOUSEHOLD_CONFLICT') return 409;
  if (code === 'HOUSEHOLD_INVALID') return 400;
  return 403; // Unknown/missing grant stays fail-closed; never expose details to the caller.
}

// The scoped Postgres transaction holds the write lock. Do not replay a truncated history.
export async function openHouseholdHistory<T>(tx: PostgresTransaction) {
  const { rows } = await tx.query<{ sequence: number; payload: T }>(
    'SELECT sequence,payload FROM open_etf_runtime.household_events ORDER BY sequence LIMIT $1',
    [maxHouseholdEvents + 1]
  );
  const events = rows.map((row) => row.payload);
  let tail = rows.at(-1)?.sequence ?? 0;
  function reserve(count: number) {
    if (events.length + count > maxHouseholdEvents || tail + count > 2147483647)
      throw householdError('CAPACITY', 'Household history limit reached');
  }
  reserve(0);
  return {
    events,
    reserve,
    async append(event: T) {
      reserve(1);
      const next = tail + 1;
      await tx.query(
        'INSERT INTO open_etf_runtime.household_events(sequence,payload) VALUES ($1,$2::jsonb)',
        [next, JSON.stringify(event)]
      );
      tail = next;
      events.push(event);
    }
  };
}
