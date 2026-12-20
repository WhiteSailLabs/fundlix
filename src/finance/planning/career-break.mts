import { z } from 'zod';
import { cashfloor } from '../cashfloor.mts';
import { cents } from './budget.mts';
import { projectRetirementGap } from './retirement-gap.mts';

const fields = z.strictObject({
  openingCashCents: cents.nullish(),
  floorCents: cents.nullish(),
  monthlyNetExpenseCents: cents.nullish(),
  allowedGapIncreaseCents: cents.nullish(),
  retirement: z.record(z.string(), z.unknown()).nullish()
});
const yuan = (n: number) => String(Math.floor(n / 100)) + '.' + String(n % 100).padStart(2, '0');

export function careerBreak(raw: unknown) {
  const input = fields.parse(raw);
  const {
    openingCashCents,
    floorCents,
    monthlyNetExpenseCents,
    allowedGapIncreaseCents,
    retirement
  } = input;
  if (
    openingCashCents == null ||
    floorCents == null ||
    monthlyNetExpenseCents == null ||
    allowedGapIncreaseCents == null ||
    retirement == null
  )
    return {
      status: 'unknown',
      missing: Object.keys(fields.shape).filter((k) => input[k as keyof typeof input] == null),
      maxMonths: null
    };
  if ('savingPause' in retirement) throw Error('BASELINE_ALREADY_PAUSED');
  const original = projectRetirementGap(retirement);
  // Only living costs leave this separate cash reserve. Skipped contributions affect the pension projection.
  const cash = cashfloor({
    currency: 'CNY',
    openingLiquidCash: yuan(openingCashCents),
    floor: yuan(floorCents),
    events: [
      {
        id: 'net-living-cost',
        month: 'monthly',
        amount: '-' + yuan(monthlyNetExpenseCents),
        status: 'assumed'
      }
    ]
  });
  const horizon = Math.min(cash.horizonMonths, original.workingMonths);
  const evidence = {
    input,
    currency: 'CNY',
    horizonMonths: horizon,
    baselineGapCents: original.gapCents,
    monthlySavingCents: original.contributionCents
  };
  if (cash.openingShortfall !== '0.00')
    return {
      ...evidence,
      status: 'below-floor-at-start',
      maxMonths: null,
      openingShortfall: cash.openingShortfall
    };
  const trials = [];
  for (const row of cash.months.slice(0, horizon)) {
    const paused = projectRetirementGap({
      ...retirement,
      savingPause: { firstMonth: 1, lastMonth: row.month, livingCostsFundedSeparately: true }
    });
    const increase = BigInt(paused.gapCents) - BigInt(original.gapCents);
    const failed = [];
    if (row.baselineShortfall !== '0.00') failed.push('cash-floor');
    if (increase > BigInt(allowedGapIncreaseCents)) failed.push('retirement-gap');
    const trial = {
      months: row.month,
      remainingCashCny: row.beforeAdditional,
      skippedSavingsCents: String(BigInt(original.contributionCents) * BigInt(row.month)),
      retirementGapCents: paused.gapCents,
      gapIncreaseCents: String(increase),
      failed
    };
    trials.push(trial);
    if (failed.length)
      return {
        ...evidence,
        status: 'bounded',
        maxMonths: row.month - 1,
        firstFailure: trial,
        trials
      };
  }
  return {
    ...evidence,
    status: 'horizon-reached',
    maxMonths: null,
    atLeastMonths: horizon,
    firstFailure: null,
    trials
  };
}
