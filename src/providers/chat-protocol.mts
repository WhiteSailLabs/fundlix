import type { Diagnostic, Fields, Proposal, ToolCall } from './contracts.mts';

type DiagnosticShape = Pick<Diagnostic, 'wireFinish' | 'wireContent' | 'wireCalls'>;
const isList = (x: unknown): x is unknown[] => Array.isArray(x);
// Serialized arguments and transport framing are not provider token windows.
export const MAX_TOOL_ARGUMENT_BYTES = 2 * 1048576;
export const DEFAULT_PROVIDER_RESPONSE_BYTES = 16 * 1048576;
// Only normalization rejection sites in this module can mint this diagnostic; provider objects cannot.
const diagnostics = new WeakMap<object, Diagnostic>();

export function projectChatNormalizationDiagnostic(error: unknown) {
  const value = error && typeof error === 'object' ? diagnostics.get(error) : null;
  return value ? { ...value } : null;
}
function reject(reason: string, shape: DiagnosticShape = {}): never {
  const error = Object.assign(new Error('INCOMPLETE_OR_UNSUPPORTED_PROTOCOL'), {
    code: 'PROVIDER_PROTOCOL_INVALID'
  });
  diagnostics.set(
    error,
    Object.freeze({
      schemaVersion: 'provider-protocol-diagnostic@1',
      phase: 'normalization',
      reason,
      ...shape
    })
  );
  throw error;
}
// Shared closed classification; a recognized non-success finish never yields a proposal.
export function classifyNonSuccessfulFinish(finish: unknown) {
  switch (finish) {
    case 'length':
      return { finishKind: 'incomplete', code: 'PROVIDER_OUTPUT_INCOMPLETE' };
    case 'content_filter':
      return { finishKind: 'filtered', code: 'PROVIDER_OUTPUT_FILTERED' };
    case 'insufficient_system_resource':
      return { finishKind: 'resource-interrupted', code: 'PROVIDER_RESOURCE_INTERRUPTED' };
    case 'aborted':
      return { finishKind: 'aborted', code: 'PROVIDER_GENERATION_ABORTED' };
    default:
      return null;
  }
}
export const plainObject = (x: unknown): x is Fields =>
  x !== null && typeof x === 'object' && !Array.isArray(x);
export function normalizeChatCompletion(response: unknown): Proposal {
  if (!plainObject(response) || !isList(response.choices) || response.choices.length !== 1)
    reject('CHOICE_COUNT');
  if (!plainObject(response.choices[0])) reject('CHOICE_SHAPE');
  const { message, finish_reason: finish } = response.choices[0];
  if (
    !plainObject(message) ||
    message.role !== 'assistant' ||
    message.refusal ||
    message.audio ||
    message.function_call
  )
    reject('MESSAGE_SHAPE_OR_UNSUPPORTED');
  const nonSuccess = classifyNonSuccessfulFinish(finish);
  if (nonSuccess) {
    const error = Object.assign(new Error(nonSuccess.code), { code: nonSuccess.code });
    diagnostics.set(
      error,
      Object.freeze({
        schemaVersion: 'provider-protocol-diagnostic@1',
        phase: 'normalization',
        reason: 'NON_SUCCESS_FINISH',
        finishKind: nonSuccess.finishKind
      })
    );
    throw error;
  }
  const usage = response.usage ?? null;
  if (
    finish === 'stop' &&
    typeof message.content === 'string' &&
    !(message.tool_calls as { length?: unknown } | null)?.length
  )
    return { kind: 'final', text: message.content, usage };
  if (
    finish !== 'tool_calls' ||
    !isList(message.tool_calls) ||
    !message.tool_calls.length ||
    message.tool_calls.length > 16
  ) {
    // Fixed labels only. Never log the reply, tool names/args, or arbitrary provider strings.
    reject('FINISH_OR_CALLS_SHAPE', {
      wireFinish:
        finish === 'stop' || finish === 'tool_calls'
          ? finish
          : finish == null
            ? 'missing'
            : 'other',
      wireContent:
        typeof message.content === 'string' ? 'text' : message.content == null ? 'absent' : 'other',
      wireCalls:
        message.tool_calls == null
          ? 'absent'
          : !isList(message.tool_calls)
            ? 'other'
            : message.tool_calls.length === 0
              ? 'empty'
              : message.tool_calls.length <= 16
                ? 'bounded'
                : 'excess'
    });
  }
  const ids = new Set<string>();
  const calls = message.tool_calls.map((c): ToolCall => {
    if (!plainObject(c)) reject('CALL_SHAPE');
    if (
      c.type !== 'function' ||
      typeof c.id !== 'string' ||
      !c.id ||
      ids.has(c.id) ||
      !plainObject(c.function) ||
      typeof c.function.name !== 'string' ||
      typeof c.function.arguments !== 'string' ||
      Buffer.byteLength(c.function.arguments) > MAX_TOOL_ARGUMENT_BYTES
    )
      reject('CALL_IDENTITY_OR_ARGUMENTS_TYPE');
    ids.add(c.id);
    let args: unknown;
    try {
      args = JSON.parse(c.function.arguments);
    } catch (error) {
      if (error instanceof SyntaxError) reject('ARGUMENTS_JSON');
      throw error;
    }
    if (!plainObject(args)) reject('ARGUMENTS_OBJECT');
    return { id: c.id, name: c.function.name, arguments: args };
  });
  return { kind: 'calls', calls, usage };
}

export function parseChatCompletionJson(text: string): Proposal {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) reject('RESPONSE_JSON');
    throw error;
  }
  return normalizeChatCompletion(parsed);
}
