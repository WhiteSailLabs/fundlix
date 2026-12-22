import { LEGACY_CLOSE_TOOL } from '../../data/tools.mts';
import { fetchWindFundDailyClose } from './wind-fund.mjs';
import {
  windDatePattern,
  windCodePattern,
  validateWindQuery as validate,
  verifyWindResult as verifyResult
} from './daily-close-contract.mts';

export const OWNER_WIND_TOOL_NAMES = Object.freeze([LEGACY_CLOSE_TOOL]);
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const credentials = new WeakMap<object, string>();

// Opt-in must be owned by the server deployer. Presence of a secret alone is
// not permission to send questions/data or call vendor tools. No secret is
// serializable even if this returned launch setting accidentally gets logged.
export function prepareOwnerWind(input: unknown, env: NodeJS.ProcessEnv = process.env) {
  if (input === undefined || input === false) return null;
  if (input !== true) fail('GUI_WIND_CONFIG_INVALID');
  const key = Object.hasOwn(env, 'WIND_API_KEY') ? env.WIND_API_KEY : null;
  if (typeof key !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(key)) fail('GUI_WIND_KEY_REQUIRED');
  const setting = Object.freeze({});
  credentials.set(setting, key);
  return setting;
}

// Call only for a frozen enabled profile. Admission calls without settings and
// gets identical definitions; all vendor I/O occurs lazily inside execute.
export async function openOwnerWind({
  settings,
  signal: runSignal,
  fetchFn = globalThis.fetch
}: { settings?: object | null; signal?: AbortSignal; fetchFn?: typeof fetch } = {}) {
  const controller = new AbortController();
  const attempted = new Set();
  const key = settings && credentials.get(settings);
  const close = async () => {
    controller.abort();
  };
  const tool = {
    name: OWNER_WIND_TOOL_NAMES[0],
    description:
      'Read Wind fund market data: daily unadjusted exchange closing prices for one six-digit Shanghai (.SH) or Shenzhen (.SZ) fund code and an explicit inclusive window of up to 31 calendar days. Not NAV, not adjusted return, not real-time intraday quotes. Missing trading days are not zero. Report date, basis, vendor and request-only identity if applicable; do not claim this is a verified report citation.',
    parameters: {
      type: 'object',
      properties: {
        windCode: { type: 'string', pattern: windCodePattern },
        beginDate: { type: 'string', pattern: windDatePattern },
        endDate: { type: 'string', pattern: windDatePattern }
      },
      required: ['windCode', 'beginDate', 'endDate'],
      additionalProperties: false
    },
    validate,
    verifyResult,
    async execute(args: unknown, { signal }: { signal?: AbortSignal } = {}) {
      validate(args);
      if (!key) fail('GUI_WIND_KEY_REQUIRED');
      const signals = [
        controller.signal,
        ...[runSignal, signal].filter((value): value is AbortSignal => value !== undefined)
      ];
      if (signals.some((s) => s.aborted)) fail('WIND_FUND_ABORTED');
      const queryId = JSON.stringify([args.windCode, args.beginDate, args.endDate]);
      if (attempted.has(queryId)) fail('GUI_WIND_REQUEST_ALREADY_ATTEMPTED');
      attempted.add(queryId);
      // The original adapter owns endpoint and arguments, timeouts, response
      // bounds, status normalization, redirect refusal, and single dispatch.
      const host = {
        apiKey: key,
        signal: AbortSignal.any(signals),
        fetchFn
      };
      const result = await fetchWindFundDailyClose(args, host);
      verifyResult(result, { call: { arguments: args } });
      return result;
    }
    // No reconciliation/recovery adapter: host retains native unknown/fencing
    // rather than replaying a vendor call whose transport outcome is unknown.
  };
  return { extensions: [tool], close };
}
