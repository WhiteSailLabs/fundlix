import type { Fields } from './contracts.mts';

// Shared by stored project records and configuration decoding so canonical
// bytes, accepted fields and error codes remain identical in both paths.
export function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
export const object = (v: unknown): v is Fields =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
export const canonical = (v: unknown): string =>
  JSON.stringify(v, (_, x) =>
    object(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]])
        )
      : x
  );
export const hex = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export const keys = (v: unknown, allowed: readonly string[]) => {
  if (!object(v) || Object.keys(v).some((k) => !allowed.includes(k)))
    fail('PROJECT_INVALID_FIELDS');
};
export const integer = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
