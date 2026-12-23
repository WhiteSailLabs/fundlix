// Reconstruct evidence only from the consumed prefix of the committed Session snapshot.
// This projection does not read or write rows, execute tools, or initialize a Project.
import { validateSource } from '../artifacts/source.mts';
import { validateSourceDescriptor } from '../artifacts/result-store.mts';
import { webProvenanceSha256 } from '../artifacts/web-source.mts';
import {
  RESEARCH_DELIVERY_LIMITS,
  RESEARCH_DELIVERY_TOOL,
  validDeliveryId as id,
  validateDeliveryArguments,
  deliveryCanonical,
  deliverySha256,
  sameDeliveryValue as same,
  failDelivery as fail,
  hasResearchDelivery
} from '../runtime/ordered-delivery-contract.mts';
import type { RuntimeToolCall } from '../runtime/proposal.mts';

type EvidenceFields = {
  kind?: string;
  resultRef?: string;
  sourceId?: string;
  documentId?: string;
  name?: string;
  version?: string;
  page?: number;
  sha256?: string;
  mediaType?: string;
  web?: unknown;
  pdf?: { cell?: unknown; tables?: unknown };
};
type HostResult = EvidenceFields & { webSha256?: string; pdfEvidenceSha256?: string };
// Tool output is not evidence just because it has a familiar shape.
// Only the consumed prefix, source registry and transport-specific checks below admit it.
type ResultValue = EvidenceFields & {
  sources?: EvidenceFields[];
  text?: string;
  textSha256?: string;
  url?: string;
  sourceRef?: string;
  manifestSha256?: string;
  schemaVersion?: string;
  status?: string;
  view?: { schemaVersion?: string; integrity?: string };
};
type Citation = { callId: string; ref: string; source: EvidenceFields };
type Message = {
  role: string;
  calls?: readonly RuntimeToolCall[];
  callId?: string;
  result?: {
    callId: string;
    status?: string;
    dispatched?: boolean;
    effective?: RuntimeToolCall;
    value?: unknown;
  };
};
type DeliveryDefinition = {
  bindings?: { adapters?: readonly unknown[] };
  config: { documentProtection?: unknown; allowedTools?: readonly string[]; publication?: string };
};
export type DeliveryRun = {
  runId: string;
  rootId: string;
  parentRunId: string | null;
  definition: DeliveryDefinition;
  snapshot: {
    phase: string;
    cursor: number;
    messages: readonly Message[];
    host?: { results: readonly HostResult[] } | null;
    inFlight?: { callId: string; name: string; effective: RuntimeToolCall } | null;
    proposal?: { calls?: readonly RuntimeToolCall[] } | null;
  };
};
type Accepted = { call: RuntimeToolCall; value: ResultValue | null | undefined };

const hash = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// Only results consumed before this delivery call supply evidence. Later model
// text, a search hit and a matching number do not establish an original source.
function acceptedPrefix(run: DeliveryRun, call: RuntimeToolCall): Accepted[] {
  const messages = run.snapshot.messages;
  const occurrences = messages
    .flatMap((message) => (message.role === 'assistant' ? (message.calls ?? []) : []))
    .filter((item) => item.id === call.id);
  if (occurrences.length !== 1 || !same(occurrences[0], call)) fail('DELIVERY_CALL_UNBOUND');
  const resultAt = messages.findIndex(
    (message) => message.role === 'tool' && message.callId === call.id
  );
  const prefix = resultAt < 0 ? messages : messages.slice(0, resultAt);
  const calls = new Map<string, RuntimeToolCall>(),
    seen = new Set<string>(),
    result: Accepted[] = [];
  for (const message of prefix) {
    if (message.role === 'assistant')
      for (const candidate of message.calls ?? []) {
        if (calls.has(candidate.id)) fail('DELIVERY_HISTORY_CONFLICT');
        calls.set(candidate.id, candidate);
      }
    if (message.role !== 'tool') continue;
    const candidate = calls.get(message.callId!),
      receipt = message.result;
    if (!candidate || seen.has(message.callId!) || receipt?.callId !== candidate.id)
      fail('DELIVERY_HISTORY_CONFLICT');
    seen.add(message.callId!);
    if (
      receipt.status !== 'succeeded' ||
      receipt.dispatched !== true ||
      (receipt.effective && !same(receipt.effective, candidate))
    )
      continue;
    result.push({ call: candidate, value: receipt.value as Accepted['value'] });
  }
  return result;
}

function sourceCandidates(accepted: readonly Accepted[], registered: readonly HostResult[]) {
  const refs = new Map<string, Citation>();
  function add(ref: string, item: Citation) {
    if (!ref) return;
    const previous = refs.get(ref);
    if (previous && !same(previous.source, item.source)) fail('DELIVERY_SOURCE_CONFLICT');
    if (!previous) refs.set(ref, item);
  }
  for (const { call, value } of accepted) {
    for (const source of [value, ...(Array.isArray(value?.sources) ? value.sources : [])]) {
      if (!source?.sourceId || !source.resultRef) continue;
      try {
        validateSource(source);
      } catch {
        continue;
      }
      if (!/^result:sha256:[a-f0-9]{64}$/.test(source.resultRef)) continue;
      // A tool returning a Source-shaped object is not a source admission.
      // Reuse the original Host's acquired registry, including PDF/web identity.
      const admitted = registered.find(
        (item) => item.kind === 'source' && item.resultRef === source.resultRef
      );
      if (!admitted) continue;
      try {
        validateSourceDescriptor(admitted);
      } catch {
        fail('DELIVERY_SOURCE_REGISTRY_CHANGED');
      }
      if (
        (
          ['sourceId', 'documentId', 'name', 'version', 'page', 'sha256', 'mediaType'] as const
        ).some((key) => source[key] !== admitted[key]) ||
        (source.web ? webProvenanceSha256(source.web) : undefined) !== admitted.webSha256 ||
        (source.pdf?.cell || source.pdf?.tables
          ? deliverySha256(JSON.stringify(source.pdf))
          : undefined) !== admitted.pdfEvidenceSha256
      )
        continue;
      const item = { callId: call.id, ref: source.sourceId, source: structuredClone(source) };
      add(source.sourceId, item);
      add(source.resultRef, item);
    }
    if (
      !['public_web_read', 'public_web_continue', 'public_web_linked_pdf_page'].includes(
        call.name
      ) ||
      typeof value?.text !== 'string' ||
      !Number.isSafeInteger(value.page) ||
      value.page! < 1
    )
      continue;
    const pdf = call.name === 'public_web_linked_pdf_page';
    if (
      !(pdf
        ? ['web-pdf-original-page', 'web-pdf-original-cell@1'].includes(value.kind!)
        : ['public-web-page@1', 'public-web-page@2'].includes(value.kind!))
    )
      continue;
    if (deliverySha256(value.text) !== (pdf ? value.sha256 : value.textSha256)) continue;
    let url;
    try {
      url = new URL(value.url!);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' || url.username || url.password) continue;
    const ref = pdf ? 'PDF:' + value.sourceRef : 'WEB:' + value.manifestSha256 + ':' + value.page;
    if (
      !(pdf
        ? /^PDF:web-pdf-(page|cell):sha256:[a-f0-9]{64}$/.test(ref)
        : /^WEB:[a-f0-9]{64}:[1-9][0-9]{0,2}$/.test(ref))
    )
      continue;
    add(ref, { callId: call.id, ref, source: structuredClone(value) });
  }
  return refs;
}

function chartCandidate(item: Accepted) {
  const { call, value } = item;
  if (
    call.name === 'render_financial_chart' &&
    value?.schemaVersion === 'agent-financial-chart@1' &&
    value.status === 'saved' &&
    value.view?.schemaVersion === 'financial-chart-view@1' &&
    hash(value.view.integrity)
  )
    return { callId: call.id, value: structuredClone(value) };
  if (
    call.name === 'build_financial_chart' &&
    value?.schemaVersion === 'financial-chart@1' &&
    hash(value.sha256)
  )
    return { callId: call.id, value: structuredClone(value) };
  return null;
}

export function prepareDeliveryPart(run: DeliveryRun, call: RuntimeToolCall) {
  const args = validateDeliveryArguments(call?.arguments);
  if (
    call.name !== RESEARCH_DELIVERY_TOOL ||
    !id(call.id) ||
    run.parentRunId !== null ||
    run.rootId !== run.runId ||
    !hasResearchDelivery(run.definition) ||
    run.definition.config.documentProtection !== undefined ||
    !run.definition.config.allowedTools?.includes(RESEARCH_DELIVERY_TOOL) ||
    run.definition.config.publication !== 'publication@1'
  )
    fail('DELIVERY_SCOPE_MISMATCH');
  const accepted = acceptedPrefix(run, call),
    sources = sourceCandidates(accepted, run.snapshot.host?.results ?? []);
  const charts = new Map(
    accepted
      .map(chartCandidate)
      .filter((chart) => chart !== null)
      .map((chart) => [chart.callId, chart])
  );
  const citations = args.sourceRefs.map((ref) => {
    const value = sources.get(ref);
    if (!value) fail('DELIVERY_SOURCE_NOT_CONSUMED');
    return { ...structuredClone(value), ref };
  });
  const chartPayloads = args.chartCallIds.map((callId) => {
    const value = charts.get(callId);
    if (!value) fail('DELIVERY_CHART_NOT_CONSUMED');
    return structuredClone(value);
  });
  const content = { text: args.text, citations, charts: chartPayloads };
  const payload = deliveryCanonical(content);
  if (Buffer.byteLength(payload) > RESEARCH_DELIVERY_LIMITS.partBytes) fail('DELIVERY_PART_BOUND');
  return {
    partId: args.partId,
    call: structuredClone(call),
    content,
    payload,
    payloadHash: deliverySha256(payload),
    textHash: deliverySha256(args.text)
  };
}
