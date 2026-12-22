import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const localFile = (path) => fileURLToPath(new URL('../' + path, import.meta.url));

test('both published career-break examples reproduce the cash and retirement limits in the CLI', () => {
  // Read back the numbers a visitor actually sees against the existing career-break CLI.
  // Each option changes only the reserve floor; no separate website calculation.
  const careerInput = JSON.parse(
    readFileSync(localFile('fixtures/wealth-life/career-break.json'), 'utf8')
  );
  assert.equal(careerInput.floorCents, 3000000);
  const careerPages = ['try/', 'zh-CN/try/'].map((page) => {
    const html = readFileSync(localFile('docs-site/public/' + page + 'index.html'), 'utf8');
    const ex = html.match(
      /<details id="career-break"><summary>[^<]+<\/summary>([\s\S]*?)<\/details>/
    );
    assert.ok(
      ex?.[1].includes('fixtures/wealth-life/career-break.json'),
      page + ' shows the inputs'
    );
    return [
      ...ex[1].matchAll(
        /<tr><th scope="row">([^<]+)<\/th><td>([^<]+)<\/td><td>([^<]+)<\/td><\/tr>/g
      )
    ].map((row) =>
      row
        .slice(1)
        .flatMap((s) => (s.match(/[0-9][0-9,]*/g) ?? []).map((v) => Number(v.replaceAll(',', ''))))
    );
  });
  const expectedCareerRows = [];
  for (const [floorCents, failingConstraint] of [
    [careerInput.floorCents, 'retirement-gap'],
    [4200000, 'cash-floor']
  ]) {
    const plan = JSON.parse(
      execFileSync(
        process.execPath,
        [localFile('src/finance/planning/career-break-cli.mts'), '-'],
        { encoding: 'utf8', input: JSON.stringify({ ...careerInput, floorCents }) }
      )
    );
    assert.equal(plan.status, 'bounded');
    assert.deepEqual(plan.firstFailure.failed, [failingConstraint]);
    expectedCareerRows.push([
      floorCents / 100,
      plan.maxMonths,
      plan.firstFailure.months,
      Number(plan.firstFailure.remainingCashCny),
      Number(plan.firstFailure.gapIncreaseCents) / 100
    ]);
  }
  for (const rows of careerPages)
    assert.deepEqual(rows, expectedCareerRows, 'Career-break table matches both actual limits');
});
