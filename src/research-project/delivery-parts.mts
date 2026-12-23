import { isDeepStrictEqual } from 'node:util';
import type { RuntimeToolCall } from '../runtime/proposal.mts';
import { prepareDeliveryPart, type DeliveryRun } from '../session/research-delivery-facts.mts';
import type { Delivered } from '../session/research-delivery-rows.mts';
import {
  RESEARCH_DELIVERY,
  RESEARCH_DELIVERY_TOOL,
  RESEARCH_DELIVERY_LIMITS,
  exactDeliveryFields as exact,
  validateDeliveryArguments,
  failDelivery as fail
} from '../runtime/ordered-delivery-contract.mts';

// Keep the original Project API; Session reads its own rows without loading this tool.
export {
  RESEARCH_DELIVERY,
  RESEARCH_DELIVERY_BINDING,
  RESEARCH_DELIVERY_TOOL,
  RESEARCH_DELIVERY_LIMITS,
  validateDeliveryArguments,
  hasResearchDelivery,
  deliveryCanonical,
  deliverySha256
} from '../runtime/ordered-delivery-contract.mts';
export { prepareDeliveryPart } from '../session/research-delivery-facts.mts';
export {
  RESEARCH_DELIVERY_SCHEMA,
  hasResearchDeliveryTable,
  readResearchDeliveryParts,
  readResearchDeliveryPartsEffects,
  appendResearchDeliveryPart,
  appendResearchDeliveryPartEffects,
  validateResearchDeliveryDatabase,
  validateResearchDeliveryDatabaseEffects
} from '../session/research-delivery-rows.mts';

type DeliveryToolOptions<Claim> = {
  runId: string;
  getClaim(): Claim;
  onDelivery?(event: { runId: string; receipt: unknown }): unknown;
  nativeSession?: boolean;
  store: {
    inspect(runId: string): DeliveryRun;
    researchDeliveryParts(runId: string): readonly Delivered[];
    readResearchDeliveryContextAsync?(
      runId: string
    ): Promise<{ run: DeliveryRun; parts: readonly unknown[] }>;
    commitResearchDeliveryPart(token: Claim, call: RuntimeToolCall): unknown;
    commitResearchDeliveryPartAsync?(token: Claim, call: RuntimeToolCall): Promise<unknown>;
  };
};
type ToolContext = { callId: string; signal?: AbortSignal };

export function createResearchDeliveryTool<Claim>({
  store,
  runId,
  getClaim,
  onDelivery,
  nativeSession
}: DeliveryToolOptions<Claim>) {
  if (
    nativeSession &&
    (typeof store.readResearchDeliveryContextAsync !== 'function' ||
      typeof store.commitResearchDeliveryPartAsync !== 'function')
  )
    fail('ASYNC_RESEARCH_DELIVERY_UNAVAILABLE');
  const existing = async (
    args: Partial<ReturnType<typeof validateDeliveryArguments>>,
    callId: string
  ) => {
    const { run, parts } = nativeSession
      ? await store.readResearchDeliveryContextAsync!(runId)
      : { run: store.inspect(runId), parts: undefined };
    const call = { id: callId, name: RESEARCH_DELIVERY_TOOL, arguments: args };
    const prepared = prepareDeliveryPart(run, call);
    const part = (
      (parts as readonly Delivered[] | undefined) ?? store.researchDeliveryParts(runId)
    ).find((value) => value.receipt.callId === callId);
    if (!part) return null;
    if (part.receipt.partId !== args.partId || part.receipt.payloadHash !== prepared.payloadHash)
      fail('DELIVERY_PART_CONFLICT');
    return part;
  };
  return {
    name: RESEARCH_DELIVERY_TOOL,
    recoveryVersion: RESEARCH_DELIVERY,
    description:
      'Persist one complete ordered answer section before showing it. Use a unique stable partId, exact text, already consumed original sourceRefs and already consumed chart tool call IDs. Sections are immutable; corrections are new sections. Do not include model reasoning or transport fragments. This does not finish the task; finish through the normal final answer.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['partId', 'text', 'sourceRefs', 'chartCallIds'],
      properties: {
        partId: { type: 'string', maxLength: 200 },
        text: { type: 'string', maxLength: RESEARCH_DELIVERY_LIMITS.textBytes },
        sourceRefs: {
          type: 'array',
          maxItems: RESEARCH_DELIVERY_LIMITS.citations,
          uniqueItems: true,
          items: { type: 'string' }
        },
        chartCallIds: {
          type: 'array',
          maxItems: RESEARCH_DELIVERY_LIMITS.charts,
          uniqueItems: true,
          items: { type: 'string' }
        }
      }
    },
    validate: validateDeliveryArguments,
    async execute(args: object, { callId, signal }: ToolContext) {
      signal?.throwIfAborted();
      const call = { id: callId, name: RESEARCH_DELIVERY_TOOL, arguments: args };
      const receipt = nativeSession
        ? await store.commitResearchDeliveryPartAsync!(getClaim(), call)
        : store.commitResearchDeliveryPart(getClaim(), call);
      // Notification is not proof of delivery. A consumer reads committed parts
      // by ordinal, including when its notification was lost during a crash.
      if (onDelivery)
        try {
          await onDelivery({ runId, receipt: structuredClone(receipt) });
        } catch {
          /* Readback remains authoritative. */
        }
      return receipt;
    },
    async reconcile(args: object, { callId }: ToolContext) {
      const part = await existing(args, callId);
      // A receipt proves this local effect. Never re-execute an absent receipt.
      return part ? { ...part.receipt, idempotent: false } : null;
    },
    async verifyResult(value: unknown, { call }: { call: RuntimeToolCall }) {
      const part = await existing(call.arguments, call.id);
      if (
        !part ||
        !exact(value, [...Object.keys(part.receipt), 'idempotent']) ||
        typeof value.idempotent !== 'boolean' ||
        !isDeepStrictEqual(
          Object.fromEntries(Object.keys(part.receipt).map((key) => [key, value[key]])),
          part.receipt
        )
      )
        fail('DELIVERY_RECEIPT_CHANGED');
    }
  };
}

export const RESEARCH_DELIVERY_GUIDANCE =
  '\n\nOrdered research delivery: as each useful section is ready, call send_answer_part with a stable unique partId. Include only original sourceRefs already read and chart call IDs already generated in this Run. Keep delivered text unchanged; publish any correction as a later section. Continue research from the accepted tool history after a safe restart. Finally save the required report and give the normal final answer. Do not claim uncommitted model stream fragments as delivered sections.';
