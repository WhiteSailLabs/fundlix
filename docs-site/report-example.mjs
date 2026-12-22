import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const readJSON = path => JSON.parse(readFileSync(path, 'utf8'));
const ids = ['orion-revenue-2024', 'orion-revenue-2025'];
const fixture = id => readFileSync(new URL('../fixtures/financial-report/' + id + '.pdf', import.meta.url));

// Only public, deterministic fields. No environment, absolute paths, raw logs or accounts.
export function extractReportReceipt(directory) {
  const raw = file => readFileSync(resolve(directory, file));
  const bytes = raw('manifest.json');
  const manifest = JSON.parse(bytes);
  for (const file of ['trace.json', 'dataset.json', 'report.md'])
    assert.equal(digest(raw(file)), manifest.files[file].sha256, file + ' differs from manifest');
  const trace = JSON.parse(raw('trace.json'));
  assert.equal(trace.datasetSha256, manifest.datasetSha256);
  const calculation = trace.comparisons.find(row => row.id === 'orion-revenue-growth');
  assert.deepEqual(calculation.operands, ids);
  const rows = ids.map(id => {
    const m = trace.metrics.find(row => row.id === id);
    return { id, disclosureId: m.disclosureId, originalSha256: m.originalSha256, receiptId: m.receiptId,
      page: m.selection.page, sourceRef: m.selection.sourceRef, raw: m.selection.raw,
      normalizedValue: m.value, unit: m.unit };
  });
  return { kind: 'verified-synthetic-report-excerpt', manifestSha256: digest(bytes),
    datasetSha256: manifest.datasetSha256, traceSha256: manifest.files['trace.json'].sha256,
    reportSha256: manifest.files['report.md'].sha256, calculationId: calculation.id,
    operandReceiptIds: calculation.operandReceiptIds, ratioIncrease: calculation.calculation.increaseRatio, rows };
}

export function validateReceipt(r) {
  assert.equal(r.kind, 'verified-synthetic-report-excerpt');
  for (const key of ['manifestSha256','datasetSha256','traceSha256','reportSha256']) assert.match(r[key], /^[0-9a-f]{64}$/);
  assert.equal(r.calculationId, 'orion-revenue-growth');
  assert.deepEqual(r.rows.map(row => row.id), ids);
  assert.deepEqual(r.rows.map(row => row.receiptId), r.operandReceiptIds);
  for (const [i, row] of r.rows.entries()) {
    const disclosureId = 'orion-fy' + (2024 + i);
    assert.equal(row.disclosureId, disclosureId);
    assert.equal(row.originalSha256, digest(fixture(disclosureId)), 'Source does not match the cited PDF');
    assert.ok(row.sourceRef.startsWith(disclosureId + '@') && row.sourceRef.endsWith(':p1'), 'Source page differs');
    assert.equal(row.page, 1);
    assert.equal(row.unit, 'USD million');
  }
  const [a, b] = r.rows.map(row => row.normalizedValue);
  assert.equal((b - a) / a, r.ratioIncrease);
  return r;
}

export const reportReceipt = () => validateReceipt(readJSON(new URL('./report-example.json', import.meta.url)));
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  assert.equal(process.argv.length, 3, 'Usage: node docs-site/report-example.mjs VERIFIED_REPORT_DIRECTORY');
  console.log(JSON.stringify(validateReceipt(extractReportReceipt(process.argv[2])), null, 2));
}
