import { isDeepStrictEqual } from 'node:util';
import type { RuntimeToolCall } from '../runtime/proposal.mts';
import { isDeepResearchNeedsActive } from '../tools/research-intent.mts';
import {
  RESEARCH_NEEDS_TOOL,
  RESEARCH_NEEDS_RECEIPT,
  parseResearchNeeds,
  researchNeedLimits as limits,
  researchNeedStatuses as statuses,
  appliedResearchNeeds as applied,
  rejectedResearchNeeds as rejected
} from '../tools/research-needs-contract.mts';
import type { ResearchNeedsSnapshot } from '../tools/research-needs-projection.mts';

// Preserve the Project API; the generic runtime only consumes the committed projection.
export { RESEARCH_NEEDS_TOOL, RESEARCH_NEEDS_RECEIPT };
export {
  readResearchNeeds,
  researchNeedsInstruction
} from '../tools/research-needs-projection.mts';

type ReceiptContext = { callId: string };

export function researchNeedsTool(
  profile: unknown,
  readSnapshot: () => ResearchNeedsSnapshot | Promise<ResearchNeedsSnapshot>
) {
  async function expected(args: unknown, call: Pick<RuntimeToolCall, 'id'>) {
    const messages = (await readSnapshot())?.messages ?? [];
    if (!isDeepResearchNeedsActive(profile, messages)) return rejected('inactive');
    const submitted = messages
      .flatMap((message) =>
        message.role === 'assistant' && Array.isArray(message.calls) ? message.calls : []
      )
      .filter((item) => item.id === call.id);
    if (
      !call.id ||
      submitted.length !== 1 ||
      submitted[0].name !== RESEARCH_NEEDS_TOOL ||
      !isDeepStrictEqual(submitted[0].arguments, args)
    )
      return rejected('unmatched');
    const items = parseResearchNeeds(args);
    return items ? applied(items) : rejected('invalid_input');
  }
  const result = (args: unknown, callId: string) => expected(args, { id: callId });
  return {
    name: RESEARCH_NEEDS_TOOL,
    recoveryVersion: RESEARCH_NEEDS_RECEIPT,
    description:
      'Optional Deep research working note. Replace the research needs with the current concise list. Keep stable IDs, revise/reopen when evidence changes. This is not a source, proof, permission, or completion requirement.',
    parameters: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          minItems: 1,
          maxItems: limits.items,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', maxLength: limits.id },
              need: { type: 'string', maxLength: limits.need },
              status: { type: 'string', enum: statuses }
            },
            required: ['id', 'need', 'status'],
            additionalProperties: false
          }
        }
      },
      required: ['items'],
      additionalProperties: false
    },
    validate() {}, // Invalid optional notes produce an unapplied receipt without terminating normal research.
    async execute(args: unknown, { callId }: ReceiptContext) {
      return result(args, callId);
    },
    async reconcile(args: unknown, { callId }: ReceiptContext) {
      return result(args, callId);
    },
    async verifyResult(value: unknown, { call }: { call: RuntimeToolCall }) {
      if (!isDeepStrictEqual(value, await expected(call.arguments, call)))
        throw Object.assign(new Error('RESEARCH_NEEDS_RECEIPT_CHANGED'), {
          code: 'RESEARCH_NEEDS_RECEIPT_CHANGED'
        });
    }
  };
}
