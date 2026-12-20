import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkedIvvDisclosure } from '../docs-site/ivv-disclosure.mjs';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const read = (...args) =>
  spawnSync(process.execPath, ['examples/sec-ivv-evidence/example.mjs', ...args], {
    encoding: 'utf8'
  });
const compare = (input) =>
  spawnSync(process.execPath, ['scripts/acceptance/check-ivv.mjs'], { input, encoding: 'utf8' });
const reject = (input) => {
  const result = compare(input);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), 'IVV_RECEIPT_MISMATCH');
};

test('recheck the selected HTML against the site without equating three different digests', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ivv-replay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'private-path.html');
  const html =
    '<p>iShares Core S&amp;P 500 ETF</p><p>IVV | NYSE Arca</p>' +
    '<p>Summary Prospectus — July 31, 2026</p><table>' +
    '<tr><td>Management Fee</td><td>0.03%</td></tr>' +
    '<tr><td>Total Annual Fund Operating Expenses</td><td>0.03%</td></tr></table>';
  writeFileSync(file, html);
  const local = read('--filing', file);
  assert.equal(local.status, 0, local.stderr);
  const receipt = JSON.parse(local.stdout);
  const result = compare(local.stdout);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), {
    outcome: 'row-match',
    origin: 'unverified',
    accession: '0001193125-26-327930',
    filingDate: '2026-07-31',
    row: 'Total Annual Fund Operating Expenses',
    displayed: '0.03%',
    basisPoints: 3,
    siteExcerptSha256: checkedIvvDisclosure().excerptSha256,
    originalHtmlSha256: digest(html),
    evidenceSha256: digest(receipt.evidence.text)
  });

  reject(' '.repeat(16 * 1024) + local.stdout);
  writeFileSync(file, html.replace('0.03%</td></tr></table>', '0.04%</td></tr></table>'));
  const changed = read('--filing', file);
  assert.equal(changed.status, 0, changed.stderr);
  assert.equal(JSON.parse(changed.stdout).fee.basisPoints, 4);
  reject(changed.stdout);

  const management = receipt.evidence.text.replace(
    'Total Annual Fund Operating Expenses',
    'Management Fee'
  );
  for (const change of [
    { accession: 'other' },
    { filingDate: '2026-08-01' },
    { expectedFilingUrl: 'https://example.org/other' },
    { mode: 'synthetic' },
    { currency: 'USD' },
    { networkRequests: 1 },
    { evidence: { ...receipt.evidence, sourceId: 'another-document' } },
    { fee: { displayed: '0.03%', basisPoints: 7 } },
    { fee: { displayed: '3%', basisPoints: 3 } },
    { evidence: { ...receipt.evidence, version: 'other' } },
    { evidence: { ...receipt.evidence, text: management, sha256: digest(management) } },
    { evidence: { ...receipt.evidence, sha256: digest(html) } },
    { originalHtmlSha256: 'invalid' }
  ])
    reject(JSON.stringify({ ...receipt, ...change }));
});

test('reject the default synthetic example and incomplete input without echoing it', () => {
  const demo = read();
  assert.equal(demo.status, 0, demo.stderr);
  assert.equal(JSON.parse(demo.stdout).fee.basisPoints, 7);
  reject(demo.stdout);
  reject('');
  reject(Buffer.from([0xc0, 0xc1]));
  reject('{"private":"do-not-print"');
});
