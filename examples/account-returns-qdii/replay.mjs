// Interpret saved Data results for a synthetic account of 100 whole shares, no fees or flows.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { accountReturns } from '../../src/finance/planning/account-returns.mts';
const day = (x) =>
  typeof x === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(x) &&
  Number.isFinite(Date.parse(x)) &&
  new Date(x).toISOString().slice(0, 10) === x;
const sameFund = (a, b) =>
  a &&
  b &&
  ['market', 'code', 'shareClass'].every((k) => typeof a[k] === 'string' && a[k] === b[k]);
function decimal(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  const s = String(value);
  if (!/^\d{1,12}(?:\.\d{1,8})?$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  return [BigInt(w + f), 10n ** BigInt(f.length)];
}
function eligible(result, date, cutoff) {
  const r = result?.row;
  return (
    result?.status === 'available' &&
    result.day === date &&
    r?.observedOn === date &&
    r.effectiveOn === date &&
    day(r.disclosedOn) &&
    r.disclosedOn >= date &&
    r.disclosedOn <= cutoff &&
    typeof r.source === 'string' &&
    r.source.length &&
    typeof r.revision === 'string' &&
    r.revision.length
  );
}
export function readMark(m) {
  const no = (reason) => ({ valueCents: null, reason });
  if (!day(m?.valuationDate) || !day(m.knownBy) || m.knownBy < m.valuationDate)
    return no('invalid-cutoff');
  if (!eligible(m.nav, m.valuationDate, m.knownBy)) return no('nav-not-available');
  const r = m.nav.row,
    n = decimal(r.value);
  if (
    !sameFund(r.fund, m.expectedFund) ||
    r.metric !== 'unit-nav' ||
    r.unit !== 'per-share' ||
    r.includesIncome !== false ||
    r.currency !== m.currency ||
    !n
  )
    return no('nav-basis-not-supported');
  let f = [1n, 1n],
    fx = null;
  if (m.currency === 'CNY') {
    if (m.fx !== null || m.fxRule !== null) return no('already-cny-do-not-convert');
  } else if (m.currency === 'USD') {
    const rule = m.fxRule;
    if (
      !rule?.source ||
      !day(rule.disclosedOn) ||
      rule.disclosedOn > m.knownBy ||
      !day(rule.effectiveOn) ||
      rule.effectiveOn > m.valuationDate ||
      !day(rule.rateDate) ||
      rule.rateDate > m.valuationDate ||
      !eligible(m.fx, rule.rateDate, m.knownBy)
    )
      return no('fund-fx-not-available');
    fx = m.fx.row;
    const quote = decimal(fx.value);
    if (
      !quote ||
      quote[0] === 0n ||
      fx.pair !== 'USD/CNY' ||
      fx.usage !== 'fund-conversion' ||
      ![1, 100].includes(fx.baseUnits) ||
      !rule.type ||
      !rule.timeZone ||
      !rule.fixing ||
      fx.rateType !== rule.type ||
      fx.timeZone !== rule.timeZone ||
      fx.fixing !== rule.fixing
    )
      return no('wrong-fx-basis');
    f = [quote[0], quote[1] * BigInt(fx.baseUnits)];
  } else return no('unsupported-currency');
  // This fixture starts with 100 old shares. At most one evidenced split on the end date.
  let held = 100n;
  if (m.terminalSplit !== null) {
    if (!eligible(m.terminalSplit, m.valuationDate, m.knownBy)) return no('split-not-available');
    const split = m.terminalSplit.row,
      ratio = decimal(split.value);
    if (
      split.metric !== 'split' ||
      split.unit !== 'ratio' ||
      split.direction !== 'new-per-old' ||
      !sameFund(split.fund, r.fund) ||
      split.currency !== r.currency ||
      !ratio ||
      ratio[0] === 0n ||
      (held * ratio[0]) % ratio[1] !== 0n
    )
      return no('wrong-split-basis');
    held = (held * ratio[0]) / ratio[1];
  }
  const num = n[0] * held * 100n * f[0],
    den = n[1] * f[1];
  if (num % den !== 0n || num / den > 100_000_000_000n)
    return no('unsupported-cent-precision-or-range');
  return {
    valueCents: Number(num / den),
    valuationDate: r.observedOn,
    navPublishedOn: r.disclosedOn,
    navSource: r.source,
    navRevision: r.revision,
    shares: held.toString(),
    splitSource: m.terminalSplit?.row?.source ?? null,
    fxDate: fx?.observedOn ?? null,
    fxPublishedOn: fx?.disclosedOn ?? null,
    fxSource: fx?.source ?? null,
    fxRevision: fx?.revision ?? null,
    ruleSource: m.fxRule?.source ?? null
  };
}
export function interval(first, last) {
  const opening = readMark(first),
    closing = readMark(last);
  if (
    opening.valueCents === null ||
    closing.valueCents === null ||
    !sameFund(first.expectedFund, last.expectedFund) ||
    first.currency !== last.currency ||
    first.terminalSplit !== null ||
    first.valuationDate >= last.valuationDate
  )
    return { opening, closing, returns: null };
  const result = accountReturns({
    currency: 'CNY',
    opening: { date: first.valuationDate, valueCents: opening.valueCents },
    closing: { date: last.valuationDate, valueCents: closing.valueCents },
    cashflows: [],
    marks: []
  });
  return {
    opening,
    closing,
    returns: { twrPeriod: result.twr.rate, xirrAnnual: result.xirr.annualRate }
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const s = JSON.parse(readFileSync(new URL('./observations.v1.json', import.meta.url), 'utf8'));
  console.log(
    JSON.stringify(
      {
        mode: s.snapshot,
        asOfJan5: interval(s.opening, s.early),
        asOfJan6: interval(s.opening, s.closing),
        referenceRateOnly: interval(s.opening, s.refOnly),
        cnyShare: interval(s.cnyOpen, s.cnyClose),
        rawNavAfterTwoForOneSplit: interval(s.splitOpen, s.splitClose)
      },
      null,
      2
    )
  );
}
