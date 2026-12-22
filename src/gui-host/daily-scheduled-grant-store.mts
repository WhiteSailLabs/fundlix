import { createHash } from 'node:crypto';
import type { PostgresTransaction } from '../postgres/async-transaction.mts';
import { createDailyScheduledGrant, permitsScheduledGrantCall } from './daily-scheduled-grant.mts';
import type { WatchRow } from './daily-watch.mts';
import { reject } from './daily-watch.mts';

type Tx = PostgresTransaction;
export type ScheduledGrantAuthority = Readonly<{
  ownerId: string;
  projectId: string;
  configRevision: string;
  route: string;
  model: string;
}>;
export type ScheduledGrantOccurrence = Readonly<{
  grantId: string;
  ordinal: number;
}>;
type GrantRow = { grant_id: string; policy: unknown; last_ordinal: number };

export async function hasScheduledGrantStore(tx: Tx) {
  const { rows } = await tx.query<{ eligible: boolean }>(
    `SELECT c.relrowsecurity AND c.relforcerowsecurity
      AND has_table_privilege(current_user,c.oid,'SELECT')
      AND has_table_privilege(current_user,c.oid,'INSERT')
      AND NOT has_table_privilege(current_user,c.oid,'UPDATE')
      AND NOT has_table_privilege(current_user,c.oid,'DELETE')
      AND NOT has_table_privilege(current_user,c.oid,'TRUNCATE')
      AND has_column_privilege(current_user,c.oid,'active','UPDATE')
      AND has_column_privilege(current_user,c.oid,'last_ordinal','UPDATE')
      AND NOT has_column_privilege(current_user,c.oid,'policy','UPDATE') AS eligible
     FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='open_etf_runtime' AND c.relname='daily_scheduled_grant' AND c.relkind='r'`
  );
  if (!rows.length) return false;
  if (!rows[0].eligible) reject(503, 'DAILY_SCHEDULED_GRANT_SCHEMA_UNQUALIFIED');
  return true;
}

export function scheduledWatchRevision(watch: WatchRow) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        watch.id,
        watch.question,
        watch.question_revision,
        watch.local_time,
        String(watch.after_ms),
        watch.enabled,
        watch.config_version,
        watch.email_enabled,
        watch.email_version,
        watch.digest_version
      ])
    )
    .digest('hex');
}

function scopeFor(authority: ScheduledGrantAuthority, watch: WatchRow) {
  return { ...authority, watchId: watch.id, watchRevision: scheduledWatchRevision(watch) };
}

const eligible = (watch: WatchRow, authority: ScheduledGrantAuthority) =>
  watch.enabled === 1 &&
  watch.config_version === authority.configRevision &&
  watch.email_enabled === 0 &&
  watch.digest_version === null;

async function activeGrant(tx: Tx, id: string): Promise<GrantRow | null> {
  const { rows } = await tx.query<GrantRow>(
    'SELECT grant_id,policy,last_ordinal FROM daily_scheduled_grant WHERE watch_id=$1 AND active',
    [id]
  );
  return rows[0] ?? null;
}

export async function inspectScheduledGrant(tx: Tx, watch: WatchRow) {
  return {
    watchRevision: scheduledWatchRevision(watch),
    activeGrantId: (await activeGrant(tx, watch.id))?.grant_id ?? null
  };
}

export async function watchOptedIntoScheduledGrants(tx: Tx, id: string) {
  return (
    (await tx.query('SELECT 1 FROM daily_scheduled_grant WHERE watch_id=$1 LIMIT 1', [id]))
      .rowCount === 1
  );
}

// All writes below run under the same workspace lock as the Daily Watch ledger.
// The caller obtains approved data from an explicitly authenticated action.
export async function replaceScheduledGrant(
  tx: Tx,
  authority: ScheduledGrantAuthority,
  watch: WatchRow,
  expected: { watchRevision: string; activeGrantId: string | null },
  approval: unknown,
  now: number,
  maxCalls: number
) {
  if (
    expected.watchRevision !== scheduledWatchRevision(watch) ||
    ((await activeGrant(tx, watch.id))?.grant_id ?? null) !== expected.activeGrantId
  )
    reject(409, 'DAILY_SCHEDULED_GRANT_CHANGED');
  if (approval === null) {
    await tx.query('UPDATE daily_scheduled_grant SET active=false WHERE watch_id=$1 AND active', [
      watch.id
    ]);
    return null;
  }
  if (!eligible(watch, authority)) reject(409, 'DAILY_SCHEDULED_GRANT_WATCH_INELIGIBLE');
  const policy = createDailyScheduledGrant(scopeFor(authority, watch), approval, now, maxCalls);
  if (!policy) reject(400, 'DAILY_SCHEDULED_GRANT_INVALID');
  if (
    (
      await tx.query('SELECT 1 FROM daily_scheduled_grant WHERE watch_id=$1 AND grant_id=$2', [
        watch.id,
        policy.grantId
      ])
    ).rowCount
  )
    reject(409, 'DAILY_SCHEDULED_GRANT_ID_REUSED');
  await tx.query('UPDATE daily_scheduled_grant SET active=false WHERE watch_id=$1 AND active', [
    watch.id
  ]);
  await tx.query('INSERT INTO daily_scheduled_grant(watch_id,grant_id,policy) VALUES($1,$2,$3)', [
    watch.id,
    policy.grantId,
    JSON.stringify(policy)
  ]);
  return policy.grantId;
}

export async function scheduledGrantForClaim(
  tx: Tx,
  authority: ScheduledGrantAuthority,
  watch: WatchRow,
  scheduledAt: number,
  now: number
): Promise<ScheduledGrantOccurrence | null> {
  if (!eligible(watch, authority)) return null;
  const current = await activeGrant(tx, watch.id);
  if (!current) return null;
  const ordinal = Number(current.last_ordinal) + 1;
  if (
    !permitsScheduledGrantCall(
      scopeFor(authority, watch),
      current.policy,
      current.policy,
      scheduledAt,
      now,
      ordinal
    )
  )
    return null;
  return { grantId: current.grant_id, ordinal };
}

export async function commitScheduledGrantOrdinal(
  tx: Tx,
  watchId: string,
  binding: ScheduledGrantOccurrence
) {
  const result = await tx.query(
    `UPDATE daily_scheduled_grant SET last_ordinal=$3
     WHERE watch_id=$1 AND grant_id=$2 AND active AND last_ordinal=$3::bigint-1`,
    [watchId, binding.grantId, binding.ordinal]
  );
  if (result.rowCount !== 1) reject(409, 'DAILY_SCHEDULED_GRANT_CHANGED');
}

export async function consumeScheduledGrantDispatch(
  tx: Tx,
  authority: ScheduledGrantAuthority,
  watch: WatchRow,
  claim: ScheduledGrantOccurrence & { date: string; scheduledAt: number; runId: string },
  now: number
): Promise<boolean> {
  if (!eligible(watch, authority)) return false;
  const current = await activeGrant(tx, watch.id);
  // Policy rows never change identity. Revocation/renewal only changes active.
  if (
    !current ||
    current.grant_id !== claim.grantId ||
    Number(current.last_ordinal) < claim.ordinal ||
    !permitsScheduledGrantCall(
      scopeFor(authority, watch),
      current.policy,
      current.policy,
      claim.scheduledAt,
      now,
      claim.ordinal
    )
  )
    return false;
  const result = await tx.query(
    `UPDATE daily_occurrence SET scheduled_grant_dispatched=true
     WHERE watch_id=$1 AND day=$2 AND instant=$3 AND run_id=$4 AND status='submitted'
     AND scheduled_grant_id=$5 AND scheduled_grant_ordinal=$6
     AND NOT scheduled_grant_dispatched AND NOT imported`,
    [watch.id, claim.date, claim.scheduledAt, claim.runId, claim.grantId, claim.ordinal]
  );
  return result.rowCount === 1;
}
