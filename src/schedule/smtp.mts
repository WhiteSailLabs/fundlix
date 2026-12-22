import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import {
  createScheduledReportEmailHook,
  type TransportOutcome,
  type MailPayload,
  type WatchSelector
} from './report-email.mts';

type SmtpOptions = { python?: string; testCaFile?: string };
type HookOptions = SmtpOptions & {
  resolveConfirmedWatch?: (
    selector: WatchSelector & { recipientVersion: string }
  ) => boolean | Promise<boolean>;
};

const worker = fileURLToPath(new URL('../scheduled-smtp-worker.py', import.meta.url));
function fail(): never {
  throw Object.assign(new Error('SCHEDULED_SMTP_CONFIG_INVALID'), {
    code: 'SCHEDULED_SMTP_CONFIG_INVALID'
  });
}
const mailbox = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length <= 254 &&
  /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(v);
const scalar = (v: unknown, n: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= n && !/[\x00-\x20\x7f]/.test(v);

// Deterministic recipient identity shared by the consent-only Web mount and
// the separately configured Worker. This validates metadata, not delivery.
export function scheduledSmtpRecipient(target: unknown, revision: unknown) {
  if (!mailbox(target) || !scalar(revision, 120) || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(revision))
    fail();
  return Object.freeze({
    address: target,
    version:
      'smtp-owner-' +
      createHash('sha256')
        .update(JSON.stringify([target, revision]))
        .digest('hex'),
    enabled: true,
    verified: true
  });
}

// A system service may receive a root-owned file with a read-only access
// mask. Accept that shape only on the actual read-only unit credential mount.
// An ordinary group-readable file or a path that merely looks right is unsafe.
function serviceCredential(fd: number, directory: string) {
  if (
    !/^\/run\/credentials\/[a-zA-Z0-9_.@-]+\.service$/.test(directory) ||
    realpathSync(directory) !== directory
  )
    return false;
  const id = /^mnt_id:\s+(\d+)$/m.exec(readFileSync('/proc/self/fdinfo/' + fd, 'utf8'))?.[1];
  if (!id) return false;
  return readFileSync('/proc/self/mountinfo', 'utf8')
    .split('\n')
    .some((line) => {
      const [mount, , , , point, options] = line.split(' ');
      return mount === id && point === directory && options.split(',').includes('ro');
    });
}

// Opt in to one fixed credential on the service's existing private mount.
// A missing credential never falls back to a stale environment password.
function smtpPassword(env: Readonly<NodeJS.ProcessEnv>, password?: string) {
  const source = env.ETF_SCHEDULED_SMTP_PASSWORD_SOURCE;
  if (source === undefined) return password;
  const directory = env.CREDENTIALS_DIRECTORY;
  if (source !== 'systemd' || password !== undefined || !directory || !isAbsolute(directory))
    fail();
  try {
    const fd = openSync(
      join(directory, 'fundlix-scheduled-smtp-password'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    try {
      const file = fstatSync(fd);
      const privateFile = file.uid === process.geteuid?.() && !(file.mode & 0o077);
      const mounted =
        file.uid === 0 &&
        [0o400, 0o440].includes(file.mode & 0o7777) &&
        serviceCredential(fd, directory);
      if (
        !file.isFile() ||
        file.nlink !== 1 ||
        file.size < 1 ||
        file.size > 2048 ||
        (!privateFile && !mounted)
      )
        fail();
      const value = readFileSync(fd, 'utf8');
      if (!/^[!-~]+$/.test(value)) fail();
      return value;
    } finally {
      closeSync(fd);
    }
  } catch {
    fail();
  }
}

// Only the service operator supplies env/options. The browser cannot configure
// a relay host, submit SMTP credentials, or choose a recipient.
export function prepareScheduledSmtp(
  env: Readonly<NodeJS.ProcessEnv>,
  { python = '/usr/bin/python3', testCaFile }: SmtpOptions = {}
) {
  const prefix = 'ETF_SCHEDULED_SMTP_';
  const get = (name: string) =>
    Object.hasOwn(env, prefix + name) ? env[prefix + name] : undefined;
  if (get('ENABLED') === undefined || get('ENABLED') === '0') return null;
  const host = get('HOST'),
    tls = get('TLS'),
    sender = get('FROM'),
    target = get('VERIFIED_TO'),
    version = get('VERIFIED_TO_VERSION');
  const user = get('USER'),
    credentials = smtpPassword(env, get('PASSWORD')),
    port = get('PORT') ?? (tls === 'implicit' ? '465' : '587');
  const profile = get('PROFILE') ?? 'generic-smtp';
  // A generic relay does not promise deduplication. Bind the vendor header to
  // the explicit Resend profile and exact official TLS endpoint only.
  if (
    !['generic-smtp', 'resend-smtp'].includes(profile) ||
    (profile === 'resend-smtp' &&
      (host !== 'smtp.resend.com' ||
        user !== 'resend' ||
        (tls === 'implicit' ? port !== '465' : port !== '587')))
  )
    fail();
  if (
    get('ENABLED') !== '1' ||
    !scalar(host, 253) ||
    !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host) ||
    (tls !== 'implicit' && tls !== 'starttls') ||
    !/^[1-9]\d{0,4}$/.test(port) ||
    Number(port) > 65535 ||
    !mailbox(sender) ||
    !scalar(user, 320) ||
    typeof credentials !== 'string' ||
    !credentials.length ||
    credentials.length > 2048 ||
    credentials.includes('\0') ||
    typeof python !== 'string' ||
    !isAbsolute(python) ||
    (testCaFile !== undefined && (typeof testCaFile !== 'string' || !isAbsolute(testCaFile)))
  )
    fail();
  const destination = scheduledSmtpRecipient(target, version);
  const childEnv = {
    SMTP_HOST: host,
    SMTP_TLS: tls,
    SMTP_PORT: port,
    SMTP_FROM: sender,
    SMTP_USER: user,
    SMTP_PROFILE: profile,
    ...(testCaFile ? { SMTP_TEST_CA: testCaFile } : {})
  };
  return Object.freeze({
    // Values including recipient and credentials are never returned by JSON.
    resolveDestination: () => destination,
    async transport(payload: MailPayload): Promise<TransportOutcome> {
      if (
        payload?.to !== destination.address ||
        typeof payload.subject !== 'string' ||
        typeof payload.text !== 'string' ||
        (payload.html !== undefined && typeof payload.html !== 'string') ||
        !/^[a-f0-9]{64}$/.test(payload.idempotencyKey)
      )
        return { status: 'not-dispatched' };
      const envelope = JSON.stringify(payload);
      if (Buffer.byteLength(envelope) > 800000) return { status: 'not-dispatched' };
      return new Promise<TransportOutcome>((resolve) => {
        const proc = execFile(
          python,
          ['-I', worker],
          { env: childEnv, timeout: 25000, maxBuffer: 1024 },
          (error, stdout) => {
            if (error)
              return resolve({
                status:
                  error.code === 'ENOENT' || error.code === 'EACCES' ? 'not-dispatched' : 'unknown'
              });
            const status = stdout.trim();
            // SMTP has no portable idempotency receipt. This is a local reference to
            // the stable Message-ID, not proof of recipient delivery or deduplication.
            if (status === 'accepted')
              return resolve({ status, receiptId: 'smtp-' + payload.idempotencyKey });
            resolve({ status: status === 'not-dispatched' ? status : 'unknown' });
          }
        );
        if (!proc.stdin) return resolve({ status: 'unknown' });
        proc.stdin.on('error', () => {});
        // Never put the password in the helper's argv, initial environment or MIME payload.
        proc.stdin.end('[' + JSON.stringify(credentials) + ',' + envelope + ']');
      });
    }
  });
}

// CLI/host can compose this only after reading a currently confirmed watch
// destination policy; the env is the operator's verified recipient binding,
// not a self-service verification flow.
export function createScheduledSmtpHook(
  env: Readonly<NodeJS.ProcessEnv>,
  { resolveConfirmedWatch, ...options }: HookOptions = {}
) {
  const adapter = prepareScheduledSmtp(env, options);
  if (!adapter) return undefined;
  if (typeof resolveConfirmedWatch !== 'function') fail();
  return createScheduledReportEmailHook({
    transport: adapter.transport,
    resolveConfirmedDestination: async (selector) => {
      const destination = adapter.resolveDestination();
      return (await resolveConfirmedWatch({
        ...selector,
        recipientVersion: destination.version
      })) === true
        ? destination
        : null;
    }
  });
}
