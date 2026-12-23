#!/usr/bin/env node
import { version } from './version.mjs';
import { main } from '../../src/agent/command.mts';
import { runResearchCli } from '../../src/research-project/cli.mts';

import { research, original } from './research.mjs';
import { isObservationRunId, observe, report } from './observation.mjs';

class InvalidUsage extends Error {}

const [command, ...args] = process.argv.slice(2);
const jsonErrors =
  args.at(-1) === '--json' &&
  ['init', 'ask', 'runs', 'report', 'data', 'read', 'export', 'doctor'].includes(command);
if (command !== 'research' && args.at(-1) === '--json') args.pop();
try {
  switch (command) {
    case 'init':
    case 'ask':
    case 'runs':
    case 'report': {
      if (!jsonErrors) {
        process.exitCode = await research(command, args);
        break;
      }
      // The native CLI can emit Run status before returning a failure. Only
      // release its output after success, and never forward its failure text.
      const stdout = [];
      const stderr = [];
      const status = await research(command, args, {
        stdout: { write: (chunk) => stdout.push(chunk) },
        stderr: { write: (chunk) => stderr.push(chunk) }
      });
      if (status) {
        writeJsonError(status === 2);
      } else {
        for (const chunk of stdout) process.stdout.write(chunk);
        for (const chunk of stderr) process.stderr.write(chunk);
      }
      break;
    }
    case 'data':
      if (args.length > 1) throw new InvalidUsage('Usage: fundlix data [FILE]');
      console.log(JSON.stringify(await observe(args[0])));
      break;
    case 'read':
      if (args.length !== 1) throw new InvalidUsage('Usage: fundlix read RUN_ID');
      if (jsonErrors && !isObservationRunId(args[0])) throw new InvalidUsage();
      console.log(JSON.stringify(await report(args[0])));
      break;
    case 'export':
      if (args.length !== 4 && !(args.length === 6 && args[4] === '--project' && args[5]))
        throw new InvalidUsage(
          'Usage: fundlix export RUN_ID CASE_ID CASE_VERSION RUBRIC_VERSION [--project DIR]'
        );
      const [runId, caseId, caseVersion, rubricVersion] = args;
      if (jsonErrors && args.length === 4 && !isObservationRunId(runId)) throw new InvalidUsage();
      const answer =
        args.length === 6 ? await original(args[5], runId) : (await report(runId)).answer;
      console.log(
        JSON.stringify({
          schema: 'fundlix-eval-answers@1',
          answers: [{ caseId, caseVersion, rubricVersion, status: 'completed', answer }]
        })
      );
      break;
    case 'demo': {
      // This is a product example, not a capability of the pure Agent CLI.
      const examples = new Map([
        [
          'career-break',
          async () => {
            if (args.includes('--output'))
              throw new Error(
                'career-break prints JSON only; redirect stdout to save the calculation.'
              );
            const { careerBreak } = await import('../../src/finance/planning/career-break.mts');
            const { readFile } = await import('node:fs/promises');
            const input = JSON.parse(
              await readFile(
                new URL('../../fixtures/wealth-life/career-break.json', import.meta.url),
                'utf8'
              )
            );
            const { status: limit, maxMonths, firstFailure, ...evidence } = careerBreak(input);
            return {
              status: 'completed',
              mode: 'synthetic-calculation',
              limit,
              maxMonths,
              firstFailure,
              ...evidence
            };
          }
        ]
      ]);
      await main(args.length ? args : ['--case', 'document-compare'], examples);
      break;
    }
    case 'research':
      process.exitCode = await runResearchCli(args);
      break;
    case '-v':
    case '--version':
      console.log(version);
      break;
    case 'doctor':
      if (args.length) throw new InvalidUsage('Usage: fundlix doctor [--json]');
      console.log(JSON.stringify({ version, node: process.version, data: hasData() }));
      break;
    case undefined:
    case '--help':
      console.log(`Fundlix CLI ${version}
  demo --list                          List example IDs as JSON
  demo [--case ID | --observe DIR]     Run or inspect an offline example
  doctor                               Check Node and Data availability
  data [FILE] | read ID                Save or read a local observation
  init --project DIR [--config FILE]   Create a research project
  ask --project DIR --run ID --question FILE|- --approve-provider --approve-data --approve-cost
  runs --project DIR                   List local research Run IDs
  report --project DIR --run ID        Read a saved research result
  export ID CASE_ID CASE_VERSION RUBRIC_VERSION [--project DIR]
  research --help                      Advanced commands and Eval batch handoff

Try a synthetic example offline (no API key, database or model needed)
  fundlix demo --list
  fundlix demo --case document-compare
  fundlix demo --case career-break     How long can a fictional household pause work?

Ask can incur charges. Use ETF_OPENAI_API_KEY for the default project.
Use --key-stdin only with a question file. Research results are JSON by default.`);
      break;
    default:
      console.error('Unknown command. Run fundlix --help.');
      process.exitCode = 2;
  }
} catch (error) {
  if (jsonErrors) {
    writeJsonError(error instanceof InvalidUsage);
  } else {
    console.error(error.message);
    process.exitCode = 1;
  }
}

function writeJsonError(invalidUsage) {
  process.exitCode = invalidUsage ? 2 : 1;
  process.stderr.write(
    JSON.stringify({
      schema: 'fundlix-cli-error@1',
      kind: invalidUsage ? 'invalid_usage' : 'execution_failed',
      message: invalidUsage
        ? 'Invalid arguments. Run fundlix --help.'
        : 'Command failed. Check local inputs or the saved Run before retrying.'
    }) + '\n'
  );
}

function hasData() {
  try {
    import.meta.resolve('@fundlix/data');
    return true;
  } catch {
    return false;
  }
}
