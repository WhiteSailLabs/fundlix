import { readFileSync } from 'node:fs';
import { careerBreak } from './career-break.mts';
const args = process.argv.slice(2);
try {
  if (args.length !== 1) throw Error();
  const source =
    args[0] === '--example'
      ? new URL('../../../fixtures/wealth-life/career-break.json', import.meta.url)
      : args[0] === '-'
        ? 0
        : args[0];
  console.log(JSON.stringify(careerBreak(JSON.parse(readFileSync(source, 'utf8'))), null, 2));
} catch {
  console.error(
    'Expected a valid unpaused CNY scenario. Usage: career-break-cli.mts --example | FILE | -'
  );
  process.exitCode = 1;
}
