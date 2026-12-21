import type { UsSymbol } from '@fundlix/data';

type QueryFields = Readonly<Record<string, string | undefined>> & {
  handle: string;
  on: string;
};
export function invalid(): never {
  throw Object.assign(Error('OWNER_DATA_INVALID_QUERY'), { code: 'OWNER_DATA_INVALID_QUERY' });
}
function fields(value: unknown): value is QueryFields {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    'handle' in value &&
    typeof value.handle === 'string' &&
    'on' in value &&
    typeof value.on === 'string' &&
    Object.values(value).every((field) => typeof field === 'string')
  );
}
export function queryFields(input: unknown) {
  if (!fields(input)) invalid();
  return input;
}
export function textField(value: string | undefined) {
  if (value === undefined) invalid();
  return value;
}
export const usSymbols = ['IBM', 'SPY', 'IVV', 'VOO', 'QQQ'] as const satisfies readonly UsSymbol[];
export function usSymbol(value: string | undefined) {
  return usSymbols.find((symbol) => symbol === value) ?? invalid();
}
export function holdingAsset(value: string | undefined) {
  if (value !== 'stock' && value !== 'bond') invalid();
  return value;
}
