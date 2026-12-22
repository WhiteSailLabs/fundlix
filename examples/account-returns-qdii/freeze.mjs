// Recreate the teaching fixture with the published @fundlix/data package. No network calls.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const pkg = resolve(process.argv[2] ?? '');
const meta = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));
if (meta.name !== '@fundlix/data' || meta.version !== '1.4.0')
  throw Error('Expected an unpacked @fundlix/data@1.4.0 package directory');
const { readFundSeries, readFxSeries } = await import(pathToFileURL(join(pkg, 'dist/index.mjs')));
const { profile: template } = await import(
  pathToFileURL(join(pkg, 'examples/research-inputs.mjs'))
);
const evidence = (source, disclosedOn) => ({
  source: 'synthetic:' + source,
  revision: 'v1',
  disclosedOn,
  retrievedAt: '2026-01-08T12:00:00Z'
});
function mark(
  currency,
  date,
  publication,
  knownBy,
  value,
  rate,
  usage = 'fund-conversion',
  splitSeries = false,
  terminalSplit = false
) {
  const fund = {
    ...template.fund,
    shareClass: splitSeries ? 'USD-SPLIT' : currency === 'USD' ? 'USD-A' : 'CNY-A'
  };
  const profile = { ...template, fund, currency };
  const query = { profile, from: date, through: date, knownBy };
  const nav = {
    ...evidence('nav-' + fund.shareClass, publication),
    fund,
    observedOn: date,
    effectiveOn: date,
    value,
    metric: 'unit-nav',
    unit: 'per-share',
    currency,
    includesIncome: false
  };
  const fx = {
    ...evidence('conversion-table', date),
    observedOn: date,
    effectiveOn: date,
    value: rate,
    pair: 'USD/CNY',
    baseUnits: 100,
    usage,
    rateType: 'closing-mid',
    timeZone: 'Asia/Shanghai',
    fixing: '16:00'
  };
  const split = {
    ...nav,
    ...evidence('split-register', publication),
    metric: 'split',
    unit: 'ratio',
    direction: 'new-per-old',
    value: 2
  };
  const series = readFundSeries(query, terminalSplit ? [nav, split] : [nav], []).series;
  const navDay = series.find((x) => x.metric === 'unit-nav').days[0];
  const fxDay =
    currency === 'USD'
      ? readFxSeries(
          { ...query, pair: 'USD/CNY', rateType: 'closing-mid', usage: 'fund-conversion' },
          [fx]
        ).days[0]
      : null;
  const selected = (d) => (d === null ? null : { day: d.day, status: d.status, row: d.row });
  return {
    knownBy,
    valuationDate: date,
    expectedFund: fund,
    currency,
    fxRule:
      currency === 'USD'
        ? {
            source: 'synthetic:fund-rule-v1',
            disclosedOn: '2024-03-01',
            effectiveOn: '2024-03-01',
            rateDate: date,
            type: 'closing-mid',
            timeZone: 'Asia/Shanghai',
            fixing: '16:00'
          }
        : null,
    terminalSplit: terminalSplit
      ? selected(series.find((x) => x.metric === 'split').days[0])
      : null,
    nav: selected(navDay),
    fx: selected(fxDay)
  };
}
const opening = mark('USD', '2024-12-31', '2025-01-03', '2025-01-03', 1, 700);
const closing = mark('USD', '2025-12-31', '2026-01-06', '2026-01-06', 1.1, 710);
const early = mark('USD', '2025-12-31', '2026-01-06', '2026-01-05', 1.1, 710);
const refOnly = mark('USD', '2025-12-31', '2026-01-06', '2026-01-06', 1.1, 710, 'reference');
const cnyOpen = mark('CNY', '2024-12-31', '2025-01-03', '2025-01-03', 7, 700);
const cnyClose = mark('CNY', '2025-12-31', '2026-01-06', '2026-01-06', 7.81, 710);
const splitOpen = mark(
  'USD',
  '2024-12-31',
  '2025-01-03',
  '2025-01-03',
  1,
  700,
  'fund-conversion',
  true
);
const splitClose = mark(
  'USD',
  '2025-12-31',
  '2026-01-06',
  '2026-01-06',
  0.55,
  710,
  'fund-conversion',
  true,
  true
);
console.log(
  JSON.stringify(
    {
      snapshot: 'synthetic-qdii-usd-cny-v1',
      sourcePackage: '@fundlix/data@1.4.0',
      opening,
      closing,
      early,
      refOnly,
      cnyOpen,
      cnyClose,
      splitOpen,
      splitClose
    },
    null,
    2
  )
);
