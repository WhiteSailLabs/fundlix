import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { digest } from '../../portfolio-ledger/model.mts';
import { readRegionalReceipt } from './retirement-receipt-view.mts';

async function evaluate(method: string, input: unknown) {
  let result: unknown;
  if (method === 'region') {
    const { regionalRetirement } = await import('./retirement-region.mts');
    result = regionalRetirement(input);
  } else if (method === 'project' || method === 'ages') {
    const { retirementScenario, compareStopAges } = await import('./retirement-scenarios.mts');
    result = method === 'project' ? retirementScenario(input) : compareStopAges(input);
  } else throw Error();
  const receipt = {
    schemaVersion: 'retirement-scenario@1',
    currency: 'CNY',
    unit: 'cents',
    method,
    input,
    result
  };
  return { ...receipt, sha256: digest(receipt) };
}
try {
  const [method, path, pin, ...extra] = process.argv.slice(2);
  const pinned = method === 'verify' || method === 'read-region';
  if (!path || extra.length || pinned !== (pin !== undefined) || (pinned && !pin)) throw Error();
  const bytes = readFileSync(path === '-' ? 0 : path);
  if (bytes.length > 8 * 1024 * 1024) throw Error();
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (method === 'read-region') {
    console.log(JSON.stringify(readRegionalReceipt(data, pin!), null, 2));
  } else if (method === 'verify') {
    if (data.sha256 !== pin || !isDeepStrictEqual(data, await evaluate(data.method, data.input)))
      throw Error();
    console.log('Verified retirement-scenario@1');
  } else {
    const output = JSON.stringify(await evaluate(method, data), null, 2);
    if (Buffer.byteLength(output) + 1 > 8 * 1024 * 1024) throw Error();
    console.log(output);
  }
} catch {
  console.error(
    'Check scenario dates, amounts, rule eligibility and receipt. Usage: retirement-scenarios-cli.mts project|ages|region FILE|- or read-region|verify FILE|- SAVED_SHA256'
  );
  process.exitCode = 1;
}
