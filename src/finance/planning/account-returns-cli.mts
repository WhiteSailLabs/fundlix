import { readFileSync } from 'node:fs';
import { accountReturns } from './account-returns.mts';

const args = process.argv.slice(2);
try {
  if (args.length !== 1) throw Error();
  const sample = args[0] === '--example';
  const input = sample
    ? new URL('../../../fixtures/wealth-life/account-return-top-up.json', import.meta.url)
    : args[0] === '-'
      ? 0
      : args[0];
  console.log(
    JSON.stringify(
      {
        mode: sample ? 'synthetic' : 'user-supplied',
        ...accountReturns(JSON.parse(readFileSync(input, 'utf8')))
      },
      null,
      2
    )
  );
} catch {
  console.error(
    'Usage: account-returns-cli.mts --example | FILE | - (single-currency, dated external cashflows and balances)'
  );
  process.exitCode = 1;
}
