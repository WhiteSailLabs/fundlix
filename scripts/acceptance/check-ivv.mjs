import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { checkedIvvDisclosure, feePercentage } from '../../docs-site/ivv-disclosure.mjs';

// Compare the selected row only. The receipt cannot authenticate the operator's HTML.
function compareRow(receipt) {
  const { accession, filingDate, sourceUrl, cited, excerptSha256 } = checkedIvvDisclosure();
  const displayed = feePercentage(cited.bps);
  const documentId = 'sec-497k-ivv-' + filingDate;
  const { evidence, fee, originalHtmlSha256 } = receipt;
  assert.equal(receipt.mode, 'operator-local-file-unverified-origin');
  assert.equal(receipt.expectedFilingUrl, sourceUrl);
  assert.equal(receipt.accession, accession);
  assert.equal(receipt.filingDate, filingDate);
  assert.equal(receipt.currency, null);
  assert.equal(receipt.networkRequests, 0);
  assert.equal(evidence.documentId, documentId);
  assert.equal(evidence.version, accession);
  assert.equal(evidence.sourceId, documentId + '@' + accession + ':p1');
  assert.equal(evidence.page, 1);
  assert.equal(fee.displayed, displayed);
  assert.equal(fee.basisPoints, cited.bps);
  assert.equal(
    evidence.text,
    'Operator-supplied file, origin not verified. ' + cited.english + ': ' + displayed
  );
  assert.equal(evidence.sha256, createHash('sha256').update(evidence.text).digest('hex'));
  assert.match(originalHtmlSha256, /^[0-9a-f]{64}$/);
  return {
    outcome: 'row-match',
    origin: 'unverified',
    accession,
    filingDate,
    row: cited.english,
    displayed,
    basisPoints: cited.bps,
    siteExcerptSha256: excerptSha256,
    originalHtmlSha256,
    evidenceSha256: evidence.sha256
  };
}

try {
  assert.equal(process.argv.length, 2);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    assert.ok(bytes <= 16 * 1024);
    chunks.push(chunk);
  }
  const input = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  console.log(JSON.stringify(compareRow(JSON.parse(input)), null, 2));
} catch {
  console.error('IVV_RECEIPT_MISMATCH');
  process.exitCode = 1;
}
