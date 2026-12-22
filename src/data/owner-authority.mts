import { SOURCES_PROFILE, slots } from './owner-sources.mjs';
type Options = {
  projectId?: string;
  configSha256?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  profile?: string;
  keys?: Record<string, string>;
};
type State = Options & {
  projectId: string;
  configSha256: string;
  profile: string;
  keys: Readonly<Record<string, string>>;
  queried: Set<string>;
  requests: Map<string, Set<string>>;
  active: number;
};

export function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
function validProjectId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
}
function validDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && !/^0+$/.test(value);
}
export function validRunId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}
export function signalAbort(signal?: AbortSignal) {
  if (signal?.aborted) signal.throwIfAborted();
}
export function combinedSignal(...signals: (AbortSignal | undefined)[]) {
  const active = signals.filter((signal): signal is AbortSignal => Boolean(signal));
  return active.length > 1 ? AbortSignal.any(active) : active[0];
}
// Only the caller owns this pair. Modules outside the Web adapter cannot retrieve
// the live state from an opaque authority by importing a lookup function.
export function createAuthorityStore() {
  const authorities = new WeakMap<object, State>();
  function checkBinding(
    binding: object | undefined,
    projectId: string | undefined,
    configSha256: string | undefined
  ) {
    const state = binding && authorities.get(binding);
    if (!state) fail('OWNER_DATA_AUTHORITY_REQUIRED');
    if (state.projectId !== projectId || state.configSha256 !== configSha256)
      fail('OWNER_DATA_BINDING_MISMATCH');
    if (state.signal?.aborted) fail('OWNER_DATA_ACCESS_REVOKED');
    return state;
  }
  function ownerDataAuthority({
    projectId,
    configSha256,
    signal,
    fetchImpl,
    profile = 'fundlix-public-sofr@1',
    keys = {}
  }: Options = {}) {
    if (
      !validProjectId(projectId) ||
      !['fundlix-public-sofr@1', SOURCES_PROFILE].includes(profile) ||
      !keys ||
      typeof keys !== 'object' ||
      Array.isArray(keys) ||
      Object.entries(keys).some(
        ([name, value]) =>
          !slots.includes(name) ||
          typeof value !== 'string' ||
          !/^[ -~]{1,1024}$/.test(value) ||
          value.trim() !== value
      ) ||
      !validDigest(configSha256) ||
      (signal !== undefined && typeof signal?.throwIfAborted !== 'function') ||
      (fetchImpl !== undefined && typeof fetchImpl !== 'function')
    )
      fail('OWNER_DATA_AUTHORITY_INVALID');
    signalAbort(signal);
    const authority = Object.freeze({});
    authorities.set(authority, {
      projectId,
      configSha256,
      signal,
      fetchImpl,
      profile,
      keys: Object.freeze({ ...keys }),
      queried: new Set(),
      requests: new Map(),
      active: 0
    });
    return authority;
  }
  return { ownerDataAuthority, checkBinding };
}
