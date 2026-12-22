import { datedXirr } from './dated-xirr.mts';
import { z } from 'zod';
import { id, cents } from './budget.mts';

const cell = z
  .strictObject({
    id,
    date: z.iso.date().nullish(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullish(),
    kind: z.enum(['premium', 'survival', 'surrender', 'death']),
    basis: z.enum(['contract', 'guaranteed', 'illustrated']),
    cents,
    document: z.string().regex(/^[a-f0-9]{64}$/),
    page: z.int().positive(),
    row: z.int().positive()
  })
  .refine((r) => (r.kind === 'premium') === (r.basis === 'contract'));
const request = z.strictObject({ surrenderOn: z.iso.date(), rows: z.array(cell).min(1).max(2048) });

export function surrender(raw: unknown) {
  const { surrenderOn, rows } = request.parse(raw);
  if (new Set(rows.map((r) => r.id)).size !== rows.length) throw Error('Duplicate flow');
  const scenarios = (['guaranteed', 'illustrated'] as const).map((basis) => {
    const chosen = rows.filter(
      (r) =>
        (r.basis === 'contract' || r.basis === basis) &&
        r.kind !== 'death' &&
        (r.date == null ||
          (r.kind === 'surrender' ? r.date === surrenderOn : r.date <= surrenderOn))
    );
    const issues = chosen.flatMap((r) => [
      ...(!r.date ? [r.id + ':missing-date'] : []),
      ...(!r.currency ? [r.id + ':missing-currency'] : [])
    ]);
    const currencies = new Set(chosen.map((r) => r.currency).filter(Boolean));
    if (currencies.size > 1) issues.push('mixed-currency');
    if (chosen.filter((r) => r.kind === 'surrender').length !== 1)
      issues.push('expected-one-surrender');
    if (!chosen.some((r) => r.kind === 'premium')) issues.push('missing-premiums');
    if (issues.length) return { basis, issues, evidence: chosen, xirr: null, payback: null };
    const byDate = new Map<string, number>();
    for (const r of chosen)
      byDate.set(r.date!, (byDate.get(r.date!) ?? 0) + (r.kind === 'premium' ? -r.cents : r.cents));
    let running = 0;
    const timeline = [...byDate]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, netCents]) => ({ date, netCents, cumulativeCents: (running += netCents) }));
    const lastNegative = timeline.findLastIndex((r) => r.cumulativeCents < 0);
    return {
      basis,
      issues,
      evidence: chosen,
      timeline,
      payback: lastNegative < 0 ? null : (timeline[lastNegative + 1]?.date ?? null),
      xirr: datedXirr(timeline)
    };
  });
  return {
    surrenderOn,
    dayCount: 'ACT/365',
    scenarios,
    excludedDeath: rows.filter((r) => r.kind === 'death').map((r) => r.id)
  };
}
