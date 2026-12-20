import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runResearchCli, parseResearchArguments } from '../../src/research-project/cli.mts';
import { listResearchRunIds } from '../../src/research-project/project.mts';

const template = fileURLToPath(
  new URL('../../fixtures/research-cli-live-public-model.json', import.meta.url)
);

export async function research(command, args, jsonIO) {
  const nativeArgs =
    command === 'runs'
      ? ['project', 'inspect', ...args]
      : command === 'init'
        ? ['project', 'init', ...args, ...(args.includes('--config') ? [] : ['--config', template])]
        : ['run', command, ...args];
  // A syntax refusal is decided by the existing parser, not by scraping an
  // exception or diagnostic from execution. Leave normal native errors alone.
  if (jsonIO || command === 'runs') {
    let parsed;
    try {
      parsed = parseResearchArguments(nativeArgs);
    } catch (error) {
      if (jsonIO) return 2;
      throw error;
    }
    if (command === 'runs') {
      const runIds = await listResearchRunIds({ projectDir: parsed.options.project });
      (jsonIO?.stdout ?? process.stdout).write(JSON.stringify({ runIds }) + '\n');
      return 0;
    }
    if (
      parsed.command === 'run ask' &&
      parsed.options['key-stdin'] &&
      parsed.options.question === '-'
    )
      return 2;
  }
  return runResearchCli(nativeArgs, jsonIO);
}

// Read through the same publication boundary and redaction as "run report".
// Reject modified text instead of scoring a redacted answer as the original.
export async function original(project, runId) {
  let json = '';
  const code = await runResearchCli(['run', 'report', '--project', project, '--run', runId], {
    stdout: {
      write(chunk) {
        json += chunk;
      }
    },
    stderr: { write() {} }
  });
  if (code) throw Error('Unable to read research Run. Check fundlix report.');
  const output = JSON.parse(json);
  const text = output.answer?.text;
  if (
    output.kind !== 'published-answer' ||
    output.status !== 'completed' ||
    output.publicationStatus !== 'published' ||
    output.runId !== runId ||
    typeof text !== 'string' ||
    !text.trim() ||
    createHash('sha256').update(text).digest('hex') !== output.answer.sha256
  )
    throw Error('No verified original answer for this Run.');
  return text;
}
