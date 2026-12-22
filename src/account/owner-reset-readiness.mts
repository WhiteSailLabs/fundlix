import { canonicalAccountOrigin } from './site.mts';

type Environment = 'stage' | 'production';
type Target = Readonly<{
  environment: Environment;
  origin: string;
  storeId: string;
  subject: string;
  projectId: string;
  configSha256: string;
}>;
type Fence = Readonly<{
  target: Target;
  generation: string;
  observedAt: number;
  expiresAt: number;
}>;
type Maintenance = Fence &
  Readonly<{
    ingressFenced: boolean;
    loginIssuersDrained: boolean;
    coveredAllLoginIssuers: boolean;
    /** The operations verifier read a fence held through the transaction. */
    heldUntilCompletion: boolean;
  }>;
type Database = Fence &
  Readonly<{
    /** Boolean/count readback only. Never provide hash, email, DSN or token. */
    ownerBindings: number;
    credentialRows: number;
    passwordPresent: boolean;
    restrictedResetRole: boolean;
    newSessionWritersFenced: boolean;
    activePreviousWriterSessions: number;
  }>;

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const sha256 = /^[0-9a-f]{64}$/;
const subject = /^[A-Za-z0-9_-]{1,128}$/;
const maxFenceMs = 5 * 60 * 1000;
const code = (blocker: string | null) => ({
  status: blocker === null ? ('REVIEW_READY' as const) : ('BLOCKED' as const),
  blocker,
  resetEnabled: false as const
});

function validTarget(value: Target) {
  try {
    return (
      (value.environment === 'stage' || value.environment === 'production') &&
      canonicalAccountOrigin(value.origin).origin === value.origin &&
      uuid.test(value.storeId) &&
      subject.test(value.subject) &&
      uuid.test(value.projectId) &&
      sha256.test(value.configSha256)
    );
  } catch {
    return false;
  }
}

function sameTarget(a: Target, b: Target) {
  return (
    a.environment === b.environment &&
    a.origin === b.origin &&
    a.storeId === b.storeId &&
    a.subject === b.subject &&
    a.projectId === b.projectId &&
    a.configSha256 === b.configSha256
  );
}

function validFence(record: Fence | undefined, target: Target, now: number): record is Fence {
  return (
    !!record &&
    !!record.target &&
    sameTarget(record.target, target) &&
    sha256.test(record.generation) &&
    Number.isSafeInteger(record.observedAt) &&
    Number.isSafeInteger(record.expiresAt) &&
    record.observedAt <= now &&
    now < record.expiresAt &&
    record.expiresAt - record.observedAt <= maxFenceMs
  );
}

/**
 * Review-only coordination contract. Only trusted internal readback may supply
 * the two observations; a browser/request or operator assertion is not proof.
 * There is deliberately no DB connection, password input, HTTP/CLI endpoint or
 * reset method. A REVIEW_READY result cannot be used to authorize a reset.
 */
export function inspectOwnerResetReadiness(
  target: Target,
  maintenance: Maintenance | undefined,
  database: Database | undefined,
  now = Date.now()
) {
  if (!validTarget(target) || !Number.isSafeInteger(now))
    return code('ACCOUNT_RESET_TARGET_INVALID');
  if (
    !validFence(maintenance, target, now) ||
    maintenance.ingressFenced !== true ||
    maintenance.loginIssuersDrained !== true ||
    maintenance.coveredAllLoginIssuers !== true ||
    maintenance.heldUntilCompletion !== true
  )
    return code('ACCOUNT_RESET_LOGIN_DRAIN_UNVERIFIED');
  if (!validFence(database, target, now) || database.generation !== maintenance.generation)
    return code('ACCOUNT_RESET_DATABASE_FENCE_UNVERIFIED');
  if (
    database.ownerBindings !== 1 ||
    database.credentialRows !== 1 ||
    database.passwordPresent !== true
  )
    return code('ACCOUNT_RESET_ORIGINAL_OWNER_UNVERIFIED');
  if (database.restrictedResetRole !== true) return code('ACCOUNT_RESET_ROLE_UNVERIFIED');
  if (database.newSessionWritersFenced !== true || database.activePreviousWriterSessions !== 0)
    return code('ACCOUNT_RESET_OLD_LOGIN_WRITER_UNFENCED');
  return code(null);
}
