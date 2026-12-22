export const logRateRange = [-32, 32] as const;

// ACT/365, x = log(1+r). Scale exponents by a common positive factor before
// summing. A single sign change in dated net flows admits at most one root.
export function datedXirr(flows: { date: string; netCents: number }[]) {
  const rows = flows.filter((f) => f.netCents !== 0);
  const signs = rows
    .slice(1)
    .filter((v, i) => Math.sign(v.netCents) !== Math.sign(rows[i].netCents)).length;
  if (!signs) return { status: 'no-root', annualRate: null };
  if (signs > 1) return { status: 'multiple-root-risk', annualRate: null };
  const t0 = Date.parse(rows[0].date);
  const times = rows.map((r) => (Date.parse(r.date) - t0) / 86400000 / 365);
  const value = (x: number) => {
    const anchor = x < 0 ? times.at(-1)! : 0;
    return rows.reduce((n, r, i) => n + r.netCents * Math.exp(-x * (times[i] - anchor)), 0);
  };
  let low: number = logRateRange[0],
    high: number = logRateRange[1];
  const left = Math.sign(value(low));
  if (left === Math.sign(value(high))) return { status: 'outside-numeric-range', annualRate: null };
  for (let i = 0; i < 100; i++) {
    const mid = (low + high) / 2;
    if (Math.sign(value(mid)) === left) low = mid;
    else high = mid;
  }
  return { status: 'unique', annualRate: Math.expm1((low + high) / 2) };
}
