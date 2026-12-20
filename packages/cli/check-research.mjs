import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { assertJsonError } from './check-errors.mjs';

// Exercise the installed bin across separate processes. No ambient model key or
// database configuration is inherited. All fetch calls are intercepted.
export function checkResearch(cli) {
  const question = 'What is a unit NAV? 单位净值是什么？';
  const answer = 'A synthetic test answer.';
  const privateDiagnostic = 'fixture provider details must not be printed';
  const key = 'fixture-only-value-not-a-credential';
  writeFileSync(
    'transport.mjs',
    `
    import { appendFileSync } from 'node:fs';
    import assert from 'node:assert/strict';
    globalThis.fetch = async (url, req) => {
      appendFileSync('calls.txt','1');
      assert.equal(String(url),'https://api.openai.com/v1/responses');
      assert(req.body.includes(${JSON.stringify(question)}));
      assert(!req.body.includes(${JSON.stringify(key)}));
      if (process.argv.includes('refused-plain') || process.argv.includes('refused-json'))
        return Response.json({message:${JSON.stringify(privateDiagnostic)}}, {status:401});
      return Response.json({object:'response',status:'completed',model:JSON.parse(req.body).model,
        output:[{type:'message',status:'completed',role:'assistant',
          content:[{type:'output_text',text:${JSON.stringify(answer)}}]}],
        usage:{input_tokens:9,output_tokens:5,total_tokens:14}});
    };
  `
  );
  function invokeRaw(args, input, credential) {
    return spawnSync(process.execPath, ['--import', './transport.mjs', cli, ...args], {
      input,
      encoding: 'utf8',
      timeout: 20000,
      env: { PATH: process.env.PATH, ...(credential ? { ETF_OPENAI_API_KEY: credential } : {}) }
    });
  }
  function invoke(args, input = '', expected = 0, credential = key) {
    const r = invokeRaw(args, input, credential);
    assert.equal(r.status, expected, r.stderr || r.stdout);
    assert(!(r.stderr + r.stdout).includes(key));
    if (expected) {
      assert.equal(r.stdout, '');
      return r.stderr;
    }
    return JSON.parse(r.stdout);
  }
  const project = ['--project', 'local-project'];
  const id = ['--run', 'first'];
  const approvals = ['--approve-provider', '--approve-data', '--approve-cost'];
  const ask = ['ask', ...project, ...id, '--question', '-', ...approvals];
  invoke(['init', ...project]);
  for (const flag of approvals)
    assert.match(
      invoke(
        ask.filter((x) => x !== flag),
        question,
        1
      ),
      /CLI_REQUIRED_OPTION/
    );
  assert.match(invoke(ask, question, 1, null), /CLI_API_KEY_ENV_REQUIRED/);
  assert.match(invoke([...ask, '--key-stdin'], key, 1, null), /CLI_QUESTION_FILE_REQUIRED/);
  assert.match(invoke(ask, key, 1), /CLI_API_KEY_IN_QUESTION/);
  assert.match(invoke(ask, ' '.repeat(16001), 1), /CLI_UNSAFE_TEXT_FILE/);
  assert.match(invoke(ask, Buffer.from([255]), 1), /CLI_INVALID_UTF8/);
  assert.match(invoke(ask, '  ', 1), /CLI_EMPTY_OR_BINARY_TEXT/);
  assert.deepEqual(invoke(['runs', ...project]), { runIds: [] });
  assert(!existsSync('calls.txt'));
  const result = invoke([...ask, '--json'], question);
  assert.equal(result.output.answer.text, answer);
  assert.match(invoke(ask, question, 1), /PROJECT_RUN_ID_IN_USE/);
  assert.deepEqual(invoke(['runs', ...project]), { runIds: ['first'] });
  const saved = invoke(['report', ...project, ...id], '', 0, null);
  assert.equal(saved.answer.sha256, result.output.answer.sha256);
  const exported = invoke(['export', 'first', 'nav-definition', '1', '1', ...project], '', 0, null);
  assert.equal(exported.answers[0].answer, saved.answer.text);
  invoke(['export', 'unknown', 'nav-definition', '1', '1', ...project], '', 1, null);
  assert.equal(readFileSync('calls.txt', 'utf8'), '1');
  for (const run of ['refused-plain', 'refused-json']) {
    const refusedProject = ['--project', 'project-' + run];
    invoke(['init', ...refusedProject], '', 0, null);
    const args = ['ask', ...refusedProject, '--run', run, '--question', '-', ...approvals];
    if (run === 'refused-json') args.push('--json');
    const rejected = invokeRaw(args, question, key);
    assert.ifError(rejected.error);
    assert.equal(rejected.status, 1);
    assert(!rejected.stderr.includes(privateDiagnostic));
    assert(!rejected.stderr.includes(key));
    if (run === 'refused-json') {
      assert.equal(rejected.stdout, '');
      assertJsonError(rejected.stderr, 'execution_failed');
    } else {
      const status = JSON.parse(rejected.stdout);
      assert.equal(status.runId, run);
      assert.notEqual(status.run.status, 'completed');
    }
  }
  assert.equal(readFileSync('calls.txt', 'utf8'), '111');
  writeFileSync('research-answers.json', JSON.stringify(exported));
}
