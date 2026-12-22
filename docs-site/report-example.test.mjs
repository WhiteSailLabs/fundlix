import assert from 'node:assert/strict';
import test from 'node:test';
import { reportReceipt, validateReceipt } from './report-example.mjs';

test('the two report operands cite their own public PDFs', () => {
  const r = reportReceipt();
  assert.deepEqual(r.rows.map(x => x.normalizedValue), [1000, 1200]);
  assert.equal(r.ratioIncrease, 0.2);
});
test('a wrong PDF, another calculation receipt or a mismatched source page fails', () => {
  for (const mutate of [
    r => { r.rows[0].originalSha256 = r.rows[1].originalSha256; },
    r => r.operandReceiptIds.reverse(),
    r => { r.rows[0].sourceRef = r.rows[1].sourceRef; },
  ]) {
    const r = structuredClone(reportReceipt());
    mutate(r);
    assert.throws(() => validateReceipt(r));
  }
});
