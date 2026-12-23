import { createHash } from 'node:crypto';
import { financialChartInputLimits, sealFinancialChartEvidence } from './core.mts';
export const INPUT_CHART_SKILL = 'financial-chart-input@1';
export const INPUT_CHART_AUTO = 'financial-chart-input-auto@1';
export const inputChartChoice = (
  v: unknown
): v is typeof INPUT_CHART_SKILL | typeof INPUT_CHART_AUTO =>
  v === INPUT_CHART_SKILL || v === INPUT_CHART_AUTO;
export { INPUT_CHART_PROMPT_REVISION } from '../../runtime/product-contract.mts';
export { LEGACY_INPUT_CHART_GUIDANCE, INPUT_CHART_GUIDANCE } from './input-guidance.mts';
const source =
  /^\x60\x60\x60financial-chart-data[ \t]*\r?\n([\s\S]*?)\r?\n\x60\x60\x60[ \t]*(?=\r?$)/gm;
const isRecord = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === 'object' && !Array.isArray(x);
const list = (x: unknown): x is unknown[] => Array.isArray(x);
const exact = (o: unknown, k: string): o is Record<string, unknown> =>
  isRecord(o) && Object.keys(o).sort().join(',') === k;
interface SealDatasetOptions {
  prose?: boolean;
  sourceText?: string | null;
  position?: number;
  modelCallId?: string;
  sourceRefs?: readonly unknown[];
  sourceChecked?: boolean;
  allowUndatedModelCategory?: boolean;
}
type ReceiptBody = { receiptId: string; data: unknown };
type Receipt = ReceiptBody & { status: 'succeeded'; toolCallId: string };

const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
// Explicit Chinese category/percentage pairs, not general natural-language extraction.
// Every pair must be immediately adjacent, delimited and unit-qualified. Neither
// contextual figures nor model-computed/guessed values can enter this adapter.
function proseDatasets(text: string) {
  if (text.includes('```')) return null;
  // A colon can introduce an enumerated list (“生成两张图：柱状图：…”).
  // Only a chart name followed by its own delimiter opens a data clause.
  const marker = /(?:^|[\n；;：:]|[①②③④⑤⑥⑦⑧⑨⑩])\s*(柱状图|饼图)[ 	]*[：:，,]/gm;
  const parts = [...text.matchAll(marker)];
  if (!parts.length || parts.length > 2) return null;
  const kinds = new Map([
    ['柱状图', 'financial-columns'],
    ['饼图', 'financial-share']
  ]);
  const ds = parts.map((m, i) => {
    const tail = text.slice(m.index + m[0].length, parts[i + 1]?.index ?? text.length);
    const content = tail.split(/[。；;\n]/, 1)[0].replace(/[ 	]+$/, '');
    const pairs = content.split(/[，,、]/).map((x) => x.trim());
    if (pairs.length < 2 || pairs.length > 24) throw new Error('missing pairs');
    const rows = pairs.map((x) => {
      const match = x.match(
        /^([\p{L}][\p{L}\p{N} _-]{0,29})(?:[ \t]*[:：=＝][ \t]*|[ \t]+)([+-]?(?:\d{1,8}(?:\.\d{1,6})?))\s*[%％]$/u
      );
      if (!match) throw new Error('not an explicit percentage pair');
      return { key: match[1].trim(), value: Number(match[2]) };
    });
    return {
      kind: kinds.get(m[1]),
      asOf: null,
      unit: '%',
      keys: rows.map((x) => x.key),
      series: [{ label: '用户提供', values: rows.map((x) => x.value) }]
    };
  });
  return new Set(ds.map((d) => d.kind)).size === ds.length ? ds : null;
}
export function sealDataset(
  d: unknown,
  runId: string,
  {
    prose = false,
    sourceText = null,
    position = 0,
    modelCallId,
    sourceRefs = [],
    sourceChecked = false,
    allowUndatedModelCategory = false
  }: SealDatasetOptions = {}
) {
  if (!exact(d, 'asOf,keys,kind,series,unit') || typeof d.kind !== 'string')
    throw new Error('invalid dataset');
  const limits = financialChartInputLimits(d.kind);
  if (
    !limits ||
    !list(d.keys) ||
    !list(d.series) ||
    d.series.length < limits.minSeries ||
    d.series.length > limits.maxSeries ||
    d.keys.length < limits.minPoints ||
    d.keys.length > limits.maxPoints ||
    (!prose &&
      d.asOf === null &&
      !(modelCallId && allowUndatedModelCategory && limits.dimension === 'category'))
  )
    throw new Error('invalid dataset');
  const { keys, kind } = d;
  const series = d.series.map((row) => {
    if (
      !exact(row, limits.dual ? 'label,unit,values' : 'label,values') ||
      !list(row.values) ||
      row.values.length !== keys.length
    )
      throw new Error('invalid series');
    // The evidence owner still validates each value including finiteness and null.
    return { label: row.label, unit: row.unit, values: row.values };
  });
  if (kind === 'financial-share' && prose) {
    const total = series[0]?.values.reduce<number>((a, v) => {
      if (v !== null && typeof v !== 'number') throw new Error('invalid share');
      return a + (v ?? 0);
    }, 0);
    if (!(total > 0) || total > 100 + 1e-9) throw new Error('invalid share');
  }
  if (limits.dual) {
    const left = series.slice(0, -1),
      right = series.at(-1);
    const area = d.kind === 'financial-stacked-area-line';
    if (
      !right ||
      right.unit === d.unit ||
      left.some((s) => s?.unit !== d.unit) ||
      (area &&
        (d.unit === '%' ||
          right.unit !== '%' ||
          right.values?.some((v) => v !== null && (typeof v !== 'number' || v < 0 || v > 100)) ||
          left.some((s) => s.values?.some((v) => v !== null && (typeof v !== 'number' || v < 0))) ||
          !keys.some(
            (_, j) => j > 0 && left.every((s) => s.values?.[j] != null && s.values?.[j - 1] != null)
          )))
    )
      throw new Error('invalid dual-axis data');
  }
  if (new Set(series.map((s) => s.label)).size !== series.length)
    throw new Error('duplicate series label');
  const origin = hash(prose ? { d, sourceText, position } : d);
  const toolCallId = modelCallId ?? 'operator-chart-' + origin;
  const receipts = series.map((s): Receipt => {
    return {
      ...sealFinancialChartEvidence({
        schemaVersion: 'chart-typed-evidence@1',
        runId,
        toolCallId,
        metric: kind,
        unit: limits.dual ? s.unit : d.unit,
        basis: modelCallId
          ? sourceChecked
            ? 'source-checked'
            : 'agent-supplied'
          : 'user-supplied',
        dimension: limits.dimension,
        asOf: d.asOf,
        periodStart: null,
        label: s.label,
        provenance: modelCallId
          ? sourceChecked
            ? 'document-reported'
            : 'agent-supplied'
          : 'user-supplied',
        originReceiptIds: [
          ...sourceRefs.map((ref) => 'typed-source:sha256:' + hash(ref)),
          'typed-source:sha256:' + origin
        ],
        rows: keys.map((key, i) => ({ key, value: s.values[i] }))
      }),
      status: 'succeeded',
      toolCallId
    };
  });
  return { kind, receipts };
}
// Only the exact operator text frozen at admission is eligible; do not call on
// generated answers, tool results, retained documents or concatenated context.
export function suppliedChartDatasets(text: unknown, runId: string) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 12000) return [];
  const matches = [...text.matchAll(source)];
  try {
    if (matches.length === 1) return [sealDataset(JSON.parse(matches[0][1]), runId)];
    if (matches.length) return [];
    return (
      proseDatasets(text)?.map((d, position) =>
        sealDataset(d, runId, { prose: true, sourceText: text, position })
      ) ?? []
    );
  } catch {
    return [];
  }
}
export const suppliedChartReceipts = (text: unknown, runId: string) => {
  const ds = suppliedChartDatasets(text, runId);
  return ds.length === 1 ? ds[0] : null;
};
export const hasSuppliedChartData = (text: unknown) =>
  suppliedChartDatasets(text, 'chart-admission').length > 0;
