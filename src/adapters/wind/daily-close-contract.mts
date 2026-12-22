// Shared wire contract. This module must not import a credential holder or a vendor client.
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value: unknown, keys: string): value is Record<string, unknown> =>
  isRecord(value) && Object.keys(value).sort().join(',') === keys;
const fundCode = /^[0-9]{6}\.(SH|SZ)$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
// Expose schema strings only. Validation retains its own private RegExp instances.
export const windCodePattern = fundCode.source;
export const windDatePattern = datePattern.source;

function timestamp(value: unknown) {
  if (typeof value !== 'string' || !datePattern.test(value)) fail('GUI_WIND_INVALID_QUERY');
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value)
    fail('GUI_WIND_INVALID_QUERY');
  return ms;
}

type Query = { windCode: string; beginDate: string; endDate: string };
export function validateWindQuery(query: unknown): asserts query is Query {
  if (
    !exact(query, 'beginDate,endDate,windCode') ||
    typeof query.windCode !== 'string' ||
    !fundCode.test(query.windCode) ||
    typeof query.beginDate !== 'string' ||
    typeof query.endDate !== 'string'
  )
    fail('GUI_WIND_INVALID_QUERY');
  const days = (timestamp(query.endDate) - timestamp(query.beginDate)) / 86_400_000 + 1;
  if (days < 1 || days > 31) fail('GUI_WIND_INVALID_QUERY');
}

// No derived source IDs: these are normalized vendor observations supplied as
// untrusted data to the selected model, not immutable cited report evidence.
export function verifyWindResult(
  value: unknown,
  { call }: { call?: { arguments?: unknown } } = {}
) {
  const q = call?.arguments;
  validateWindQuery(q);
  if (
    !exact(
      value,
      'asOf,beginDate,endDate,identityConfirmation,rows,schemaVersion,source,windCode'
    ) ||
    value.schemaVersion !== 'wind-fund-daily-close@1' ||
    value.windCode !== q.windCode ||
    value.beginDate !== q.beginDate ||
    value.endDate !== q.endDate ||
    typeof value.identityConfirmation !== 'string' ||
    !['request-only', 'response-column'].includes(value.identityConfirmation) ||
    !exact(value.source, 'adjustment,domain,period,priceField,provider,suspended,tool') ||
    value.source.provider !== 'Wind' ||
    value.source.domain !== 'fund_data' ||
    value.source.tool !== 'get_fund_kline' ||
    value.source.priceField !== 'MATCH' ||
    value.source.period !== '1d' ||
    value.source.adjustment !== 'unadjusted' ||
    value.source.suspended !== 'excluded-by-request' ||
    !Array.isArray(value.rows) ||
    !value.rows.length ||
    value.rows.length > 31
  )
    fail('GUI_WIND_RESULT_CHANGED');
  let previous = '';
  for (const row of value.rows) {
    if (
      !exact(row, 'close,date') ||
      typeof row.date !== 'string' ||
      row.date < q.beginDate ||
      row.date > q.endDate ||
      row.date <= previous ||
      typeof row.close !== 'number' ||
      !Number.isFinite(row.close) ||
      row.close <= 0
    )
      fail('GUI_WIND_RESULT_CHANGED');
    try {
      timestamp(row.date);
    } catch {
      fail('GUI_WIND_RESULT_CHANGED');
    }
    previous = row.date;
  }
  if (value.asOf !== previous) fail('GUI_WIND_RESULT_CHANGED');
}
