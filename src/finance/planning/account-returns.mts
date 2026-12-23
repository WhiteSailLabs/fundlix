import { z } from 'zod';
import { datedXirr, logRateRange } from './dated-xirr.mts';

const date = z.iso.date();
const cents = z.int().min(0).max(100_000_000_000);
const balance = z.strictObject({ date, valueCents: cents });
const schema = z.strictObject({
  currency: z.literal('CNY'),
  opening: balance,
  closing: balance,
  cashflows: z
    .array(
      z.strictObject({
        date,
        direction: z.enum(['deposit', 'withdrawal']),
        cents: cents.positive()
      })
    )
    .max(2048),
  marks: z.array(balance).max(2048)
});
type Segment = {
  from: string;
  to: string;
  startingCents: number;
  beforeFlowCents: number;
  externalNetCents: number;
  afterFlowCents: number;
  rate: number;
};
type Twr = {
  status:
    'computed' | 'missing-boundary-valuation' | 'zero-base' | 'negative-balance' | 'numeric-limit';
  rate: number | null;
  at: string | null;
  segments: Segment[];
};

export function accountReturns(input: unknown) {
  const { currency, opening, closing, cashflows, marks } = schema.parse(input);
  if (opening.date >= closing.date) throw Error('INVALID_ACCOUNT_PERIOD');
  const net = new Map<string, number>();
  for (const f of cashflows) {
    if (f.date <= opening.date || f.date > closing.date) throw Error('FLOW_OUTSIDE_PERIOD');
    net.set(f.date, (net.get(f.date) ?? 0) + (f.direction === 'deposit' ? f.cents : -f.cents));
  }
  const byDate = new Map<string, number>();
  for (const m of marks) {
    if (!net.has(m.date) || byDate.has(m.date)) throw Error('INVALID_BOUNDARY_MARK');
    byDate.set(m.date, m.valueCents);
  }
  // Opening is after all opening-day transactions. Closing is after all closing-day flows.
  // Put opening/closing values and external transfers into the investor's cash account.
  const investor = new Map<string, number>([[opening.date, -opening.valueCents]]);
  for (const [d, n] of net) investor.set(d, -n);
  investor.set(closing.date, (investor.get(closing.date) ?? 0) + closing.valueCents);
  const flows = [...investor]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, netCents]) => ({ date, netCents }));
  const estimate = datedXirr(flows);
  const toleranceCents = 0.01;
  let xirr = {
    ...estimate,
    npvResidualCents: null as number | null,
    dayCount: 'ACT/365',
    log1pRateRange: logRateRange,
    maxResidualCents: toleranceCents
  };
  if (estimate.annualRate !== null) {
    const annualRate = estimate.annualRate;
    const first = Date.parse(flows.find((f) => f.netCents !== 0)!.date);
    const npv = flows.reduce(
      (s, f) =>
        f.netCents === 0
          ? s
          : s +
            f.netCents *
              Math.exp(-Math.log1p(annualRate) * ((Date.parse(f.date) - first) / 86400000 / 365)),
      0
    );
    xirr =
      Number.isFinite(npv) && Math.abs(npv) <= toleranceCents
        ? { ...xirr, npvResidualCents: npv }
        : { ...xirr, status: 'residual-not-certified', annualRate: null };
  }
  function timeWeighted(): Twr {
    const segments: Segment[] = [];
    let base = opening.valueCents,
      from = opening.date,
      factor = 1;
    const stop = (status: Twr['status'], at: string): Twr => ({ status, rate: null, at, segments });
    for (const d of [...new Set([...net.keys(), closing.date])].sort()) {
      const cash = net.get(d) ?? 0;
      if (cash === 0 && d !== closing.date) continue;
      // The closing after-flow balance and that day's net flow imply its before-flow mark.
      const end = d === closing.date ? closing.valueCents - cash : byDate.get(d);
      if (end === undefined) return stop('missing-boundary-valuation', d);
      if (d === closing.date && byDate.has(d) && byDate.get(d) !== end)
        throw Error('INCONSISTENT_CLOSING_MARK');
      if (end < 0 || end + cash < 0) return stop('negative-balance', d);
      if (base === 0) {
        // A verified empty account has no return before its first invested interval.
        if (!segments.length && end === 0 && cash > 0 && d !== closing.date) {
          base = cash;
          from = d;
          continue;
        }
        // No contribution, holdings or closing value after full liquidation: no invested interval.
        if (d === closing.date && cash === 0 && end === 0 && segments.length) break;
        return stop('zero-base', from);
      }
      const growth = end / base;
      const next = factor * growth;
      if (!Number.isFinite(next) || (next === 0 && factor > 0 && growth > 0))
        return stop('numeric-limit', d);
      factor = next;
      segments.push({
        from,
        to: d,
        startingCents: base,
        beforeFlowCents: end,
        externalNetCents: cash,
        afterFlowCents: end + cash,
        rate: growth - 1
      });
      base = end + cash;
      from = d;
    }
    return { status: 'computed', rate: factor - 1, at: null, segments };
  }
  return { currency, opening, closing, investorCashflows: flows, xirr, twr: timeWeighted() };
}
