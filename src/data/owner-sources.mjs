// @ts-check
import {
  invalid,
  queryFields,
  textField,
  holdingAsset,
  usSymbols,
  usSymbol
} from './source-fields.mts';
/** @typedef {{ keys: Readonly<Record<string,string>>; fetchImpl?: typeof fetch; secBusy?: boolean; secAfter?: number }} ReaderState */
// Authorized data feeds only. Never accept a transport, credential, provider URL,
// executable or free-form parameter map from a browser or a model.
import { isSofrDate as day } from './public-sofr-profile.mjs';
import { fetchWindFundDailyClose } from '../adapters/wind/wind-fund.mts';
import { verifyWindResult } from '../adapters/wind/daily-close-contract.mts';

export const SOURCES_PROFILE = 'fundlix-owner-sources@1';
export const slots = Object.freeze([
  'wind',
  'fred',
  'sec',
  'alphavantage',
  'twelvedata',
  'alpaca-id',
  'alpaca-secret',
  'hithink'
]);
const us = usSymbols.join(' / ');
const exchange = '六位基金代码加 .SH 或 .SZ';
/** @type {ReadonlyArray<readonly [string,string,string,string,string?,string?,boolean?]>} */
const rows = [
  ['nyfed-sofr', '纽约联储 SOFR', 'percent', 'effective-date'],
  ['bls-cpi-u', '美国 BLS CPI-U CUUR0000SA0', 'index (1982-84=100)', 'month, unadjusted'],
  [
    'fred-dgs10',
    '美联储 Board of Governors via FRED 美国十年期国债收益率 DGS10',
    'percent',
    'observation date',
    'fred'
  ],
  ['boc-usd-cad', '加拿大央行 USD/CAD', 'CAD per 1 USD', 'indicative', ''],
  [
    'ecb-eur-usd',
    '欧洲央行 EUR/USD（ECB 与德国央行两个发布渠道）',
    'USD per 1 EUR',
    'ECB reference rate'
  ],
  ['sec-aapl', 'SEC EDGAR 苹果 AAPL 年营收', 'USD', '10-K fiscal period end', 'sec'],
  ['wind-close', 'Wind 场内基金日收盘价', 'exchange price', 'close-unadjusted', 'wind', exchange],
  [
    'alphavantage-close',
    'Alpha Vantage 美股日收盘价',
    'USD',
    'close-unadjusted, compact',
    'alphavantage',
    us,
    true
  ],
  [
    'twelvedata-close',
    'Twelve Data 美股日收盘价',
    'USD',
    'close-unadjusted',
    'twelvedata',
    us,
    true
  ],
  ['alpaca-close', 'Alpaca 美股历史单市场收盘价', 'USD', 'IEX raw only', 'alpaca-id', us, true],
  [
    'hithink-nav',
    '同花顺 HiThink 场外基金单位净值',
    'CNY/share',
    'rolling month, exact day',
    'hithink',
    '六位人民币基金代码加 .OF，另填份额类别',
    true
  ],
  [
    'hithink-holdings',
    '同花顺 HiThink 基金持仓',
    'percent',
    'disclosed by cutoff',
    'hithink',
    '六位基金代码加 .OF / .SH / .SZ',
    true
  ],
  [
    'hithink-close',
    '同花顺 HiThink 场内 ETF 前复权收盘价',
    'currency unknown',
    'close-forward-adjusted',
    'hithink',
    exchange,
    true
  ]
];
/** @param {Readonly<Record<string,string>>} keys */
export function catalog(keys) {
  return rows
    .filter(
      ([handle, , , , slot]) =>
        (!slot || keys[slot]) && (handle !== 'alpaca-close' || keys['alpaca-secret'])
    )
    .map(([handle, title, unit, basis, , symbol, privateOnly]) => ({
      handle,
      title,
      unit,
      basis,
      ...(symbol ? { symbol } : {}),
      delivery: privateOnly ? 'owner-only' : 'research'
    }));
}
/** @param {unknown} raw @param {ReturnType<typeof catalog>} sources */
function inspectRead(raw, sources) {
  const args = queryFields(raw);
  if (!day(args.on)) invalid();
  const { handle, on, symbol, shareClass, from, vintage, asset, reportType, periodEnd } = args;
  const source = sources.find((item) => item.handle === handle);
  if (!source) invalid();
  const fields = ['handle', 'on'];
  if (source.symbol) {
    fields.push('symbol');
    if (
      typeof symbol !== 'string' ||
      !(source.symbol === us
        ? us.split(' / ').includes(symbol)
        : handle === 'hithink-nav'
          ? /^\d{6}\.OF$/.test(symbol)
          : handle === 'hithink-holdings'
            ? /^\d{6}\.(OF|SH|SZ)$/.test(symbol)
            : /^\d{6}\.(SH|SZ)$/.test(symbol))
    )
      invalid();
  }
  if (handle === 'hithink-nav') {
    fields.push('shareClass');
    if (typeof shareClass !== 'string' || !/^[A-Z0-9]{1,8}$/.test(shareClass)) invalid();
  }
  if (
    handle === 'hithink-holdings' &&
    [periodEnd, asset, reportType].some((v) => v !== undefined)
  ) {
    fields.push('periodEnd', 'asset', 'reportType');
    if (
      typeof periodEnd !== 'string' ||
      !day(periodEnd) ||
      periodEnd > on ||
      (asset !== 'stock' && asset !== 'bond') ||
      typeof reportType !== 'string' ||
      !/^[a-z_]{1,32}$/.test(reportType)
    )
      invalid();
  }
  if (['wind-close', 'hithink-close'].includes(handle) && from !== undefined) {
    fields.push('from');
    if (!day(from) || from > on || Date.parse(on) - Date.parse(from) > 30 * 86400000) invalid();
  }
  if (handle === 'fred-dgs10' && vintage !== undefined) {
    fields.push('vintage');
    if (!day(vintage) || vintage < on) invalid();
  }
  if (Object.keys(args).length !== fields.length || !fields.every((k) => Object.hasOwn(args, k)))
    invalid();
  return { args, source };
}
/** @param {unknown} raw @param {ReturnType<typeof catalog>} sources */
export function validateRead(raw, sources) {
  return inspectRead(raw, sources).source;
}

// Use only the official normalized result types. No provider response bodies,
// auth details, transport errors or credential-bearing URLs cross this boundary.
/** @param {typeof import('@fundlix/data')} sdk @param {ReaderState} state @param {ReturnType<typeof queryFields>} args @param {AbortSignal} signal */
async function read(sdk, state, args, signal) {
  const { handle, on, symbol, shareClass, vintage, from = on, periodEnd, asset, reportType } = args;
  const { keys, fetchImpl = globalThis.fetch } = state;
  /** @type {typeof fetch} */
  const transport = (url, options = {}) =>
    fetchImpl(url, {
      ...options,
      signal: AbortSignal.any(options.signal ? [signal, options.signal] : [signal])
    });
  const options = { signal, fetchImpl: transport };
  const ths = () => ({ ...options, thscode: textField(symbol), apiKey: keys.hithink });
  switch (handle) {
    case 'nyfed-sofr':
      return sdk.readSofr(on, options);
    case 'bls-cpi-u':
      return sdk.readCpiU(on.slice(0, 7), options);
    case 'fred-dgs10':
      return sdk.readFredDgs10(on, { ...options, apiKey: keys.fred, vintage });
    case 'boc-usd-cad':
      return sdk.readBankOfCanadaUsdCad(on, transport);
    case 'ecb-eur-usd':
      return sdk.checkEuroReferenceRate(on, transport);
    case 'sec-aapl': {
      if (state.secBusy || Date.now() < (state.secAfter ?? 0)) return { status: 'rate-limited' };
      state.secBusy = true;
      try {
        const result = await sdk
          .createSecEdgarReader({ userAgent: keys.sec, fetchImpl: transport })
          .annualRevenue({ issuer: 'AAPL', periodEnd: on });
        if (
          result.ticker !== 'AAPL' ||
          result.metric.end !== on ||
          result.metric.currency !== 'USD' ||
          !Number.isSafeInteger(result.metric.value)
        )
          throw Error();
        return {
          status: 'available',
          observedOn: on,
          value: String(result.metric.value),
          source: result.filing.url,
          filed: result.filing.filed,
          periodStart: result.metric.start,
          form: result.filing.form
        };
      } finally {
        state.secBusy = false;
        state.secAfter = Date.now() + 1000;
      }
    }
    case 'wind-close': {
      const query = { windCode: textField(symbol), beginDate: from, endDate: on };
      const result = await fetchWindFundDailyClose(query, {
        apiKey: keys.wind,
        signal,
        fetchFn: transport
      });
      verifyWindResult(result, { call: { arguments: query } });
      return { ...result, status: 'available' };
    }
    case 'alphavantage-close':
    case 'twelvedata-close': {
      const provider = handle === 'alphavantage-close' ? 'alphavantage' : 'twelvedata';
      return sdk.readUsClose(provider, usSymbol(symbol), on, {
        ...options,
        apiKey: keys[provider]
      });
    }
    case 'alpaca-close':
      return sdk.readAlpacaClose(usSymbol(symbol), on, {
        ...options,
        keyId: keys['alpaca-id'],
        secret: keys['alpaca-secret']
      });
    case 'hithink-close':
      return sdk.readHiThinkAdjustedCloses({ ...ths(), from, through: on });
    case 'hithink-holdings':
      return sdk.readHiThinkHoldings({
        ...ths(),
        knownBy: on,
        ...(periodEnd
          ? {
              history: {
                asset: holdingAsset(asset),
                reportType: textField(reportType),
                end: periodEnd
              }
            }
          : {})
      });
    case 'hithink-nav': {
      const result = await sdk.readHiThinkNavMonth({
        ...ths(),
        fund: {
          market: 'CN-OTC',
          code: textField(symbol).slice(0, 6),
          shareClass: textField(shareClass)
        },
        currency: 'CNY'
      });
      if (result.status !== 'available') return { status: result.status };
      return (
        result.observations.find((r) => r.observedOn === on) ?? { status: 'missing', value: null }
      );
    }
    default:
      invalid();
  }
}
/** @param {ReaderState} state @param {unknown} raw @param {AbortSignal} signal */
export async function readSource(state, raw, signal, privateView = false) {
  const { args, source: info } = inspectRead(raw, catalog(state.keys));
  if (info.delivery === 'owner-only' && !privateView)
    return { ...info, status: 'owner-view-required', view: '选工具 → Fundlix Data 直接查询' };
  signal.throwIfAborted();
  let result;
  try {
    const sdk = await import('@fundlix/data');
    signal.throwIfAborted();
    result = await read(sdk, state, args, signal);
  } catch {
    signal.throwIfAborted();
    return { ...info, status: 'unavailable', value: null };
  }
  signal.throwIfAborted();
  return { ...info, ...result, request: args };
}
