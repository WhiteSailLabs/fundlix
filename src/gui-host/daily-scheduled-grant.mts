/**
 * A grant policy for an explicitly approved Watch definition. This module
 * does not approve requests, own the database claim, or dispatch a model.
 */
export type WatchGrantScope = Readonly<{
  ownerId: string;
  projectId: string;
  configRevision: string;
  watchId: string;
  watchRevision: string;
  route: string;
  model: string;
}>;
type GrantRequest = {
  grantId: string;
  startsAtMs: number;
  expiresAtMs: number;
  maxCalls: number;
};
export type DailyScheduledGrant = Readonly<
  WatchGrantScope &
    GrantRequest & {
      schema: 'daily-watch-research-grant@1';
      confirmedAtMs: number;
      delivery: 'research-only';
    }
>;

const scopeFields = [
  'ownerId',
  'projectId',
  'configRevision',
  'watchId',
  'watchRevision',
  'route',
  'model'
] as const;
const requestFields = ['grantId', 'startsAtMs', 'expiresAtMs', 'maxCalls'] as const;
const grantFields = [
  ...scopeFields,
  ...requestFields,
  'schema',
  'confirmedAtMs',
  'delivery'
] as const;
const day = 86_400_000;
const maxClaimLag = 30 * 60_000;

function exact(value: unknown, fields: readonly string[]): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((key) => Object.hasOwn(value, key))
  );
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value);
// The hosted Worker uses a fixed versioned route; keep the general
// identifier grammar unchanged for models, Watch IDs, and grant IDs.
const scopeValue = (key: (typeof scopeFields)[number], value: unknown) =>
  key === 'route' && value === 'owner-responses@1' ? true : identifier(value);
const timestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

function sameScope(grant: WatchGrantScope, current: WatchGrantScope): boolean {
  return scopeFields.every((key) => scopeValue(key, current[key]) && grant[key] === current[key]);
}

function parseGrant(value: unknown): DailyScheduledGrant | null {
  if (
    !exact(value, grantFields) ||
    value.schema !== 'daily-watch-research-grant@1' ||
    value.delivery !== 'research-only' ||
    !scopeFields.every((key) => scopeValue(key, value[key])) ||
    !identifier(value.grantId) ||
    !timestamp(value.confirmedAtMs) ||
    !timestamp(value.startsAtMs) ||
    !timestamp(value.expiresAtMs) ||
    value.confirmedAtMs >= value.startsAtMs ||
    value.startsAtMs - value.confirmedAtMs > 30 * day ||
    value.startsAtMs >= value.expiresAtMs ||
    value.expiresAtMs - value.confirmedAtMs > 90 * day ||
    !count(value.maxCalls)
  )
    return null;
  return value as DailyScheduledGrant;
}

/** Used only after the authenticated operator's explicit approval. */
export function createDailyScheduledGrant(
  scope: WatchGrantScope,
  approved: unknown,
  confirmedAtMs: number,
  maxAllowedCalls: number
): DailyScheduledGrant | null {
  if (!exact(approved, requestFields) || !count(maxAllowedCalls)) return null;
  const grant = parseGrant({
    ownerId: scope.ownerId,
    projectId: scope.projectId,
    configRevision: scope.configRevision,
    watchId: scope.watchId,
    watchRevision: scope.watchRevision,
    route: scope.route,
    model: scope.model,
    ...approved,
    schema: 'daily-watch-research-grant@1',
    confirmedAtMs,
    delivery: 'research-only'
  });
  return grant && grant.maxCalls <= maxAllowedCalls ? Object.freeze(grant) : null;
}

/**
 * Recheck the persisted approval against the original claim and the current
 * definition. The ledger must supply the ordinal from the same transaction
 * that reserves it; a local counter or a newly issued grant cannot authorize
 * replay. Missing current state represents no authority.
 */
export function permitsScheduledGrantCall(
  currentScope: WatchGrantScope,
  currentGrant: unknown,
  originalGrant: unknown,
  scheduledAtMs: number,
  now: number,
  ordinal: number
): boolean {
  const original = parseGrant(originalGrant);
  const current = parseGrant(currentGrant);
  if (
    !original ||
    !current ||
    !sameScope(original, currentScope) ||
    !grantFields.every((key) => current[key] === original[key]) ||
    !timestamp(scheduledAtMs) ||
    !timestamp(now) ||
    !count(ordinal)
  )
    return false;
  return (
    scheduledAtMs >= original.startsAtMs &&
    scheduledAtMs < original.expiresAtMs &&
    now >= scheduledAtMs &&
    now < original.expiresAtMs &&
    now - scheduledAtMs < maxClaimLag &&
    ordinal <= original.maxCalls
  );
}
