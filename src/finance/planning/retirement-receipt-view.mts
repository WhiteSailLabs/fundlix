// Decode a fixed archive format, not the current calculator or regional catalog.
import { z } from 'zod';
import { digest } from '../../portfolio-ledger/model.mts';

const pin = z.string().regex(/^[0-9a-f]{64}$/);
const day = z.iso.date();
const envelope = z.strictObject({
  schemaVersion: z.literal('retirement-scenario@1'),
  currency: z.literal('CNY'),
  unit: z.literal('cents'),
  method: z.literal('region'),
  input: z.unknown(),
  result: z.unknown(),
  sha256: pin
});
const savedInput = z.object({ region: z.string().min(1), asOf: day, effectiveOn: day });
const savedResult = z.object({
  kind: z.literal('synthetic-cohort'),
  rule: z.unknown(),
  ruleSha256: pin,
  result: z.object({ gapCents: z.string().regex(/^(?:0|[1-9][0-9]*)$/) })
});
const ruleDisplay = z.object({
  region: z.string().min(1),
  revision: z.string().min(1),
  source: z.string().trim().min(1)
});

export function readRegionalReceipt(raw: unknown, savedPin: string) {
  const { sha256, ...payload } = envelope.parse(raw);
  if (pin.parse(savedPin) !== sha256 || digest(payload) !== sha256) throw Error('Receipt mismatch');
  const input = savedInput.parse(payload.input);
  const archived = savedResult.parse(payload.result);
  const rule = ruleDisplay.parse(archived.rule);
  if (digest(archived.rule) !== archived.ruleSha256 || rule.region !== input.region)
    throw Error('Stored rule mismatch');
  // A matching, separately retained digest establishes consistency only.
  // No current eligibility check, numerical recalculation or authenticity claim.
  return {
    status: 'stored-not-recalculated' as const,
    basis: 'synthetic-cohort' as const,
    receiptSha256: sha256,
    asOf: input.asOf,
    effectiveOn: input.effectiveOn,
    rule: { ...rule, sha256: archived.ruleSha256 },
    gapCents: archived.result.gapCents,
    currency: payload.currency,
    unit: payload.unit
  };
}
