import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const alpha = 'fixtures/etf-compare/alpha.json';
const beta = 'fixtures/etf-compare/beta.csv';
const validate = (...args) =>
  spawnSync(process.execPath, ['src/etf-compare-cli.mjs', 'validate', ...args], {
    encoding: 'utf8'
  });

test('single snapshot validation accepts the synthetic JSON and CSV fixtures without a comparison', () => {
  for (const file of [alpha, beta]) {
    const result = validate('--input', file);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '{"status":"valid","missing":[]}\n');
    assert.equal(result.stderr, '');
  }
});

test('single snapshot validation reports absent optional fields as missing, not invalid', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'etf-validate-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const snapshot = JSON.parse(await readFile(alpha, 'utf8'));
  delete snapshot.feeBps;
  delete snapshot.holdings;
  const file = join(root, 'partial.json');
  await writeFile(file, JSON.stringify(snapshot));
  const result = validate('--input', file);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '{"status":"valid","missing":["feeBps","holdings"]}\n');
});

test('single snapshot validation exits nonzero on malformed data without echoing raw input', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'etf-validate-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sentinel = 'SYNTHETIC_RAW_SENTINEL';

  const badFee = JSON.parse(await readFile(alpha, 'utf8'));
  badFee.feeBps = sentinel;
  const badFeeFile = join(root, 'bad-fee.json');
  await writeFile(badFeeFile, JSON.stringify(badFee));
  const fee = validate('--input', badFeeFile);
  assert.equal(fee.status, 1);
  assert.equal(fee.stdout, '');
  assert.match(fee.stderr, /^INVALID_FEE\n/);
  assert.ok(!fee.stderr.includes(sentinel));

  const syntaxFile = join(root, 'syntax.json');
  await writeFile(syntaxFile, `{"fundId": "${sentinel}",`);
  const syntax = validate('--input', syntaxFile);
  assert.equal(syntax.status, 1);
  assert.equal(syntax.stdout, '');
  assert.match(syntax.stderr, /^ETF_COMPARISON_FAILED\n/);
  assert.ok(!syntax.stderr.includes(sentinel));

  const csvFile = join(root, 'bad-csv.csv');
  await writeFile(csvFile, 'kind,key,value\nmeta,feeBps,abc\n');
  const csv = validate('--input', csvFile);
  assert.equal(csv.status, 1);
  assert.match(csv.stderr, /^INVALID_CSV_NUMBER\n/);
});

test('single snapshot validation rejects missing or unknown options', () => {
  const none = validate();
  assert.equal(none.status, 1);
  assert.match(none.stderr, /^INVALID_OPTIONS\n/);
  const extra = validate('--input', beta, '--left', alpha);
  assert.equal(extra.status, 1);
  assert.match(extra.stderr, /^ETF_COMPARISON_FAILED\n/);
});

test('comparison CLI behaviour is unchanged by the validate subcommand', () => {
  const result = spawnSync(
    process.execPath,
    [
      'src/etf-compare-cli.mjs',
      '--left',
      alpha,
      '--right',
      beta,
      '--start',
      '2026-10-01',
      '--end',
      '2026-10-31',
      '--format',
      'csv'
    ],
    { encoding: 'utf8' }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.ok(
    result.stdout.startsWith('metric,value,unit,status\r\nholdings_overlap,8000,bps,ok\r\n')
  );
});
