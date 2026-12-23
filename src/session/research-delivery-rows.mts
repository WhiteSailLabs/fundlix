// Session owns these facts and executes their statement plans inside the original transaction.
import {
  RESEARCH_DELIVERY_LIMITS,
  RESEARCH_DELIVERY_TOOL,
  exactDeliveryFields as exact,
  deliveryCanonical,
  deliverySha256,
  sameDeliveryValue as same,
  failDelivery as fail,
  hasResearchDelivery
} from '../runtime/ordered-delivery-contract.mts';
import { prepareDeliveryPart, type DeliveryRun } from './research-delivery-facts.mts';
import { runSessionEffectsSync } from './row-effects.mts';
import type { readSessionRowViewSync } from './row-view.mts';
import type { RuntimeToolCall } from '../runtime/proposal.mts';

type RunRow = Parameters<typeof readSessionRowViewSync>[1];
type Metadata = { dialect: string; hasTable(name: string): boolean };
type LocalRows = Parameters<typeof runSessionEffectsSync>[0] &
  Metadata & { exec?(sql: string): unknown };
type Step = ReturnType<Parameters<typeof runSessionEffectsSync>[1]['next']>;
type Statement = Extract<Step, { done?: false }>['value'];
type Plan<T> = Generator<Statement, T, unknown>;
type StoredPart = { fact: string; part_id: string; call_id: string; ordinal: number };
type DeliveryRunRow = Pick<
  RunRow,
  'run_id' | 'root_id' | 'parent_run_id' | 'definition' | 'snapshot'
>;

type Prepared = ReturnType<typeof prepareDeliveryPart>;
type Identity = {
  schemaVersion: 'research-delivery-part@1';
  runId: string;
  rootId: string;
  partId: string;
  ordinal: number;
  callHash: string;
  definitionHash: string;
  payloadHash: string;
  textHash: string;
  previousHash: string | null;
};
type Fact = Identity & { call: RuntimeToolCall; content: Prepared['content']; chainHash: string };
type Receipt = ReturnType<typeof receiptFor>;
export type Delivered = { receipt: Receipt; content: Fact['content'] };
type Committed = Receipt & { idempotent: boolean };

// Delivery facts live in the original Session transaction. They do not own a
// worker, a queue, a model budget or a second task lifecycle.
export const RESEARCH_DELIVERY_SCHEMA =
  'CREATE TABLE research_delivery_parts (run_id TEXT NOT NULL REFERENCES runs(run_id), ordinal INTEGER NOT NULL, part_id TEXT NOT NULL, call_id TEXT NOT NULL, fact TEXT NOT NULL, PRIMARY KEY(run_id,ordinal), UNIQUE(run_id,part_id), UNIQUE(run_id,call_id)) STRICT';

export function hasResearchDeliveryTable(db: Metadata) {
  return db.hasTable('research_delivery_parts');
}

function runFrom(row: DeliveryRunRow): DeliveryRun {
  return {
    runId: row.run_id,
    rootId: row.root_id,
    parentRunId: row.parent_run_id,
    definition: JSON.parse(row.definition),
    snapshot: JSON.parse(row.snapshot)
  };
}

function receiptFor(fact: Fact) {
  return {
    schemaVersion: 'research-delivery-receipt@1' as const,
    runId: fact.runId,
    rootId: fact.rootId,
    partId: fact.partId,
    callId: fact.call.id,
    ordinal: fact.ordinal,
    payloadHash: fact.payloadHash,
    textHash: fact.textHash,
    previousHash: fact.previousHash,
    chainHash: fact.chainHash
  };
}

function identityFor(fact: Identity) {
  return {
    schemaVersion: fact.schemaVersion,
    runId: fact.runId,
    rootId: fact.rootId,
    partId: fact.partId,
    ordinal: fact.ordinal,
    callHash: fact.callHash,
    definitionHash: fact.definitionHash,
    payloadHash: fact.payloadHash,
    textHash: fact.textHash,
    previousHash: fact.previousHash
  };
}

export function readResearchDeliveryParts(db: LocalRows, row: DeliveryRunRow) {
  return runSessionEffectsSync(db, readResearchDeliveryPartsEffects(db, row));
}
export function* readResearchDeliveryPartsEffects(
  db: Metadata,
  row: DeliveryRunRow
): Plan<Delivered[]> {
  if (!hasResearchDeliveryTable(db)) return [];
  const records = (yield [
    'rows',
    'SELECT * FROM research_delivery_parts WHERE run_id=$1 ORDER BY ordinal',
    row.run_id
  ]) as StoredPart[];
  if (records.length > RESEARCH_DELIVERY_LIMITS.parts) fail('DELIVERY_PART_BOUND');
  const run = runFrom(row);
  let previousHash: string | null = null,
    totalBytes = 0;
  return records.map((record, index) => {
    let fact: Fact;
    try {
      fact = JSON.parse(record.fact);
    } catch {
      fail('DELIVERY_INTEGRITY_FAILED');
    }
    if (
      !exact(fact, [
        'schemaVersion',
        'runId',
        'rootId',
        'partId',
        'ordinal',
        'call',
        'callHash',
        'definitionHash',
        'content',
        'payloadHash',
        'textHash',
        'previousHash',
        'chainHash'
      ]) ||
      fact.schemaVersion !== 'research-delivery-part@1' ||
      fact.runId !== row.run_id ||
      fact.rootId !== row.root_id ||
      fact.partId !== record.part_id ||
      fact.call?.id !== record.call_id ||
      fact.ordinal !== index + 1 ||
      fact.ordinal !== record.ordinal ||
      fact.previousHash !== previousHash ||
      fact.callHash !== deliverySha256(deliveryCanonical(fact.call)) ||
      fact.definitionHash !== deliverySha256(row.definition) ||
      fact.chainHash !== deliverySha256(deliveryCanonical(identityFor(fact)))
    )
      fail('DELIVERY_INTEGRITY_FAILED');
    const prepared = prepareDeliveryPart(run, fact.call);
    if (
      prepared.partId !== fact.partId ||
      prepared.payloadHash !== fact.payloadHash ||
      prepared.textHash !== fact.textHash ||
      !same(prepared.content, fact.content)
    )
      fail('DELIVERY_INTEGRITY_FAILED');
    totalBytes += Buffer.byteLength(prepared.payload);
    if (totalBytes > RESEARCH_DELIVERY_LIMITS.totalBytes) fail('DELIVERY_TOTAL_BOUND');
    previousHash = fact.chainHash;
    return { receipt: receiptFor(fact), content: structuredClone(fact.content) };
  });
}

// Either backend uses the same short statement plan after the original writer
// check. Only the existing local backend may lazily install its SQLite table.
export function appendResearchDeliveryPart(
  db: LocalRows,
  row: DeliveryRunRow,
  call: RuntimeToolCall
) {
  return runSessionEffectsSync(
    db,
    appendResearchDeliveryPartEffects(db, row, call, () => db.exec!(RESEARCH_DELIVERY_SCHEMA))
  );
}
export function* appendResearchDeliveryPartEffects(
  db: Metadata,
  row: DeliveryRunRow,
  call: RuntimeToolCall,
  installLocal?: () => unknown
): Plan<Committed> {
  const run = runFrom(row),
    state = run.snapshot;
  if (
    state.phase !== 'tool-dispatched' ||
    state.inFlight?.callId !== call.id ||
    state.inFlight?.name !== RESEARCH_DELIVERY_TOOL ||
    !same(state.inFlight.effective, call) ||
    !same(state.proposal?.calls?.[state.cursor], call)
  )
    fail('DELIVERY_DISPATCH_REQUIRED');
  const prepared = prepareDeliveryPart(run, call);
  if (!hasResearchDeliveryTable(db)) {
    if (db.dialect !== 'local' || !installLocal) fail('DELIVERY_SCHEMA_NOT_INSTALLED');
    installLocal();
  }
  const parts = yield* readResearchDeliveryPartsEffects(db, row);
  const existing = parts.find(
    (part) => part.receipt.callId === call.id || part.receipt.partId === prepared.partId
  );
  if (existing) {
    if (
      existing.receipt.callId !== call.id ||
      existing.receipt.partId !== prepared.partId ||
      existing.receipt.payloadHash !== prepared.payloadHash
    )
      fail('DELIVERY_PART_CONFLICT');
    return { ...existing.receipt, idempotent: true };
  }
  if (
    parts.length >= RESEARCH_DELIVERY_LIMITS.parts ||
    parts.reduce(
      (n, part) => n + Buffer.byteLength(deliveryCanonical(part.content)),
      Buffer.byteLength(prepared.payload)
    ) > RESEARCH_DELIVERY_LIMITS.totalBytes
  )
    fail('DELIVERY_TOTAL_BOUND');
  const unsigned: Omit<Fact, 'chainHash'> = {
    schemaVersion: 'research-delivery-part@1',
    runId: run.runId,
    rootId: run.rootId,
    partId: prepared.partId,
    ordinal: parts.length + 1,
    call: prepared.call,
    callHash: deliverySha256(deliveryCanonical(call)),
    definitionHash: deliverySha256(row.definition),
    content: prepared.content,
    payloadHash: prepared.payloadHash,
    textHash: prepared.textHash,
    previousHash: parts.at(-1)?.receipt.chainHash ?? null
  };
  const fact: Fact = {
    ...unsigned,
    chainHash: deliverySha256(deliveryCanonical(identityFor(unsigned)))
  };
  const inserted = yield [
    'change',
    'INSERT INTO research_delivery_parts(run_id,ordinal,part_id,call_id,fact) VALUES($1,$2,$3,$4,$5)',
    run.runId,
    fact.ordinal,
    fact.partId,
    call.id,
    deliveryCanonical(fact)
  ];
  if (inserted !== 1 && inserted !== 1n) fail('DELIVERY_INTEGRITY_FAILED');
  return { ...receiptFor(fact), idempotent: false };
}

export function validateResearchDeliveryDatabase(db: LocalRows) {
  return runSessionEffectsSync(db, validateResearchDeliveryDatabaseEffects(db));
}
export function* validateResearchDeliveryDatabaseEffects(db: Metadata): Plan<void> {
  if (!hasResearchDeliveryTable(db)) {
    if (db.dialect === 'postgres')
      for (const row of (yield ['scan', 'SELECT definition FROM runs']) as Iterable<
        Pick<RunRow, 'definition'>
      >) {
        if (hasResearchDelivery(JSON.parse(row.definition))) fail('DELIVERY_SCHEMA_NOT_INSTALLED');
      }
    return;
  }
  if (
    yield [
      'row',
      'SELECT 1 FROM research_delivery_parts p LEFT JOIN runs r ON r.run_id=p.run_id WHERE r.run_id IS NULL'
    ]
  )
    fail('DELIVERY_INTEGRITY_FAILED');
  for (const row of (yield [
    'scan',
    'SELECT * FROM runs WHERE run_id IN (SELECT DISTINCT run_id FROM research_delivery_parts)'
  ]) as Iterable<DeliveryRunRow>)
    yield* readResearchDeliveryPartsEffects(db, row);
}
