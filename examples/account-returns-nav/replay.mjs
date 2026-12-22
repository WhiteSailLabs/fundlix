// Historical source facts and hypothetical account actions are separate in the frozen snapshot.
import { readFileSync } from 'node:fs';
import { accountReturns } from '../../src/finance/planning/account-returns.mts';

const snapshot = JSON.parse(
  readFileSync(new URL('./observations.v1.json', import.meta.url), 'utf8')
);
function scaledInteger(text, places) {
  if (!new RegExp('^\\d+\\.\\d{' + places + '}$').test(text)) throw Error('INVALID_DECIMAL');
  return Number(text.replace('.', ''));
}
function asCents(numerator, denominator) {
  if (!Number.isSafeInteger(numerator) || numerator % denominator !== 0)
    throw Error('NONEXACT_CENT');
  return numerator / denominator;
}
const [opening, topUp, closing] = snapshot.nav;
const { openingUnits, additionalUnits } = snapshot.assumedAccount;
const position = (units, mark) => asCents(units * scaledInteger(mark.yuanPerUnit, 4), 100);
const units = openingUnits + additionalUnits;
const dividendCents = asCents(
  units * scaledInteger(snapshot.cashDistribution.yuanPerTenUnits, 3),
  100
);
function run(cashCents) {
  const valueCents = position(units, closing) + cashCents;
  const r = accountReturns({
    currency: snapshot.currency,
    opening: { date: opening.asOf, valueCents: position(openingUnits, opening) },
    closing: { date: closing.asOf, valueCents },
    cashflows: [
      { date: topUp.asOf, direction: 'deposit', cents: position(additionalUnits, topUp) }
    ],
    marks: [{ date: topUp.asOf, valueCents: position(openingUnits, topUp) }]
  });
  return {
    closingCents: valueCents,
    xirrAnnual: r.xirr.annualRate,
    twrPeriod: r.twr.rate,
    investorCashflows: r.investorCashflows,
    segments: r.twr.segments
  };
}
console.log(
  JSON.stringify(
    {
      snapshot: snapshot.snapshot,
      type: 'historical observations, hypothetical account; not investor or fund performance',
      omittedCashDividend: run(0),
      correctedAccount: run(dividendCents),
      distributionRetainedCents: dividendCents
    },
    null,
    2
  )
);
