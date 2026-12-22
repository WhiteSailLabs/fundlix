import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const chat = new URL('../src/providers/chat.mts', import.meta.url).href;
const stream = new URL('../src/providers/stream.mts', import.meta.url).href;

function inFreshProcess(entry, forbidden, source) {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
        import assert from 'node:assert/strict';
        import { registerHooks } from 'node:module';

        const [entry, forbidden] = process.argv.slice(1);
        registerHooks({
          load(url, context, nextLoad) {
            assert.notEqual(url, forbidden, 'unexpected Provider import');
            return nextLoad(url, context);
          }
        });
        const adapter = await import(entry);
        ${source}
      `,
      entry,
      forbidden
    ],
    { encoding: 'utf8', timeout: 10000, env: {} }
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
}

test('Stream loads on its own without importing the Chat gateway', () => {
  inFreshProcess(stream, chat, "assert.equal(typeof adapter.readChatStream, 'function');");
});

test('a complete non-streaming Chat call does not load the Stream adapter', () => {
  inFreshProcess(
    chat,
    stream,
    `
      let requests = 0;
      const gateway = adapter.createChatGateway({
        endpoint: 'https://example.invalid/v1/chat/completions',
        model: 'synthetic',
        apiKey: 'synthetic-placeholder',
        authorization: { providerApproved: true, syntheticDataApproved: true, costApproved: true },
        fetchImpl: async (_url, options) => {
          requests++;
          assert.equal(JSON.parse(options.body).stream ?? false, false);
          return Response.json({
            choices: [{
              finish_reason: 'stop',
              message: {role: 'assistant', content: 'offline answer'}
            }]
          });
        }
      });
      const result = await gateway.next({messages: [{role: 'user', content: 'offline'}], tools: []});
      assert.deepEqual(result, {kind: 'final', text: 'offline answer', usage: null});
      assert.equal(requests, 1);
    `
  );
});
