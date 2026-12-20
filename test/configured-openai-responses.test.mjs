import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { run } from '../src/composition/runtime.mts';
import {
  bindConfiguredOpenAIResponsesModel,
  createOpenAIResponsesGateway,
  OPENAI_RESPONSES_ENDPOINT
} from '../src/providers/openai-responses.mts';

const alpha = 'fixture-native-alpha';
const beta = 'fixture-native-beta';
const textId = 'fixture-text-only';
const models = [
  { model: alpha, capability: 'native-tools' },
  { model: beta, capability: 'native-tools' },
  { model: textId, capability: 'text' }
];
const apiKey = 'synthetic-only-not-a-live-key';
const options = {
  apiKey,
  maxOutputTokens: 1024,
  authorization: { providerApproved: true, syntheticDataApproved: true, costApproved: true }
};
const observations = new Map([['2025-01-03', 431]]);
const tool = {
  name: 'read_fixture_rate',
  description: 'Read one synthetic rate by its observation date.',
  parameters: {
    type: 'object',
    properties: { on: { type: 'string' } },
    required: ['on'],
    additionalProperties: false
  }
};
const user = { role: 'user', content: 'Read the January 3 fixture.' };
const message = (text) => ({
  type: 'message',
  role: 'assistant',
  status: 'completed',
  content: [{ type: 'output_text', text }]
});
const call = (on) => ({
  type: 'function_call',
  status: 'completed',
  call_id: 'call_observation',
  name: tool.name,
  arguments: JSON.stringify({ on })
});
const response = (model, output) =>
  Response.json({ object: 'response', model, status: 'completed', output });

function inspectRequest(target, init, model) {
  assert.equal(String(target), OPENAI_RESPONSES_ENDPOINT);
  assert.equal(init.redirect, 'error');
  assert.equal(init.headers.authorization, 'Bearer ' + apiKey);
  assert.ok(!init.body.includes(apiKey));
  const wire = JSON.parse(init.body);
  assert.equal(wire.model, model);
  assert.equal(wire.store, false);
  return wire;
}

for (const model of [alpha, beta]) {
  test('configured native Responses runs a tool round trip on ' + model, async (t) => {
    await mkdir('test-output', { recursive: true });
    const outputRoot = await mkdtemp(resolve('test-output/configured-model-'));
    t.after(() => rm(outputRoot, { recursive: true, force: true }));
    const configuredModel = bindConfiguredOpenAIResponsesModel(models, model, 'native-tools');
    const requested = [];
    const reads = [];
    const final = await run({
      question: user.content,
      outputRoot,
      requireReport: false,
      allowedTools: [tool.name],
      extensions: [
        {
          ...tool,
          validate(args) {
            assert.deepEqual(args, { on: '2025-01-03' });
          },
          async execute({ on }) {
            reads.push(on);
            return { on, rateBps: observations.get(on) };
          }
        }
      ],
      gateway: createOpenAIResponsesGateway({
        ...options,
        configuredModel,
        async fetchImpl(target, init) {
          const wire = inspectRequest(target, init, model);
          requested.push(wire.model);
          if (requested.length === 1) {
            assert.deepEqual(
              wire.tools.map((x) => x.name),
              [tool.name]
            );
            return response(model, [call('2025-01-03')]);
          }
          assert.equal(requested.length, 2);
          const priorCall = wire.input.find((x) => x.type === 'function_call');
          const output = wire.input.find((x) => x.type === 'function_call_output');
          assert.equal(priorCall.call_id, 'call_observation');
          assert.equal(output.call_id, priorCall.call_id);
          const actual = JSON.parse(output.output).value;
          assert.deepEqual(actual, { on: '2025-01-03', rateBps: 431 });
          return response(model, [message('Synthetic rate: ' + actual.rateBps + ' bps.')]);
        }
      })
    });
    assert.deepEqual(requested, [model, model]);
    assert.deepEqual(reads, ['2025-01-03']);
    assert.equal(final.status, 'completed', final.code);
    assert.equal(final.toolsDispatched, 1);
    assert.equal(final.answer, 'Synthetic rate: 431 bps.');
  });
}

test('a declared text-only model is usable for text and denies tools before calling the provider', async () => {
  const required = { code: 'OPENAI_RESPONSES_CONFIGURED_TOOL_CAPABILITY_REQUIRED' };
  assert.throws(() => bindConfiguredOpenAIResponsesModel(models, textId, 'native-tools'), required);
  const configuredModel = bindConfiguredOpenAIResponsesModel(models, textId);
  let requests = 0;
  const gateway = createOpenAIResponsesGateway({
    ...options,
    configuredModel,
    async fetchImpl(target, init) {
      assert.deepEqual(inspectRequest(target, init, textId).tools, []);
      requests++;
      return response(textId, [message('A synthetic text-only answer.')]);
    }
  });
  assert.throws(() => gateway.inputBudget.measure({ messages: [user], tools: [tool] }), required);
  await assert.rejects(gateway.next({ messages: [user], tools: [tool] }), required);
  assert.equal(requests, 0);
  const result = await gateway.next({ messages: [user], tools: [] });
  assert.equal(result.kind, 'final');
  assert.equal(result.text, 'A synthetic text-only answer.');
  assert.equal(requests, 1);

  const unsolicited = createOpenAIResponsesGateway({
    ...options,
    configuredModel,
    async fetchImpl(target, init) {
      inspectRequest(target, init, textId);
      return response(textId, [call('2025-01-03')]);
    }
  });
  await assert.rejects(unsolicited.next({ messages: [user], tools: [] }), required);
});

test('only the explicit operator allowlist can bind a compatible model', () => {
  assert.throws(() => bindConfiguredOpenAIResponsesModel(models, 'fixture-unlisted'), {
    code: 'OPENAI_RESPONSES_CONFIGURED_MODEL_NOT_ALLOWED'
  });
  for (const invalid of [
    [{ model: alpha, capability: 'unknown' }],
    [{ model: alpha, capability: 'native-tools', endpoint: 'https://synthetic.invalid' }],
    [models[0], { ...models[0], capability: 'text' }]
  ])
    assert.throws(() => bindConfiguredOpenAIResponsesModel(invalid, alpha), {
      code: 'OPENAI_RESPONSES_CONFIGURED_POLICY_INVALID'
    });
  assert.throws(() => createOpenAIResponsesGateway({ ...options, configuredModel: models[0] }), {
    code: 'OPENAI_RESPONSES_CONFIGURED_BINDING_INVALID'
  });
  const configuredModel = bindConfiguredOpenAIResponsesModel(models, alpha);
  assert.throws(
    () => createOpenAIResponsesGateway({ ...options, configuredModel, comparisonTextModel: beta }),
    { code: 'OPENAI_RESPONSES_CONFIGURED_BINDING_INVALID' }
  );
  assert.throws(
    () => createOpenAIResponsesGateway({ ...options, configuredModel, apiKey: undefined }),
    { code: 'OPENAI_RESPONSES_CONFIG_INVALID' }
  );
});

test('wrong response model and rejected credentials do not reroute or retry', async () => {
  for (const [reply, code] of [
    [() => response(beta, [message('Wrong model.')]), 'OPENAI_RESPONSES_MODEL_MISMATCH'],
    [() => new Response(null, { status: 401 }), 'OPENAI_RESPONSES_HTTP_401']
  ]) {
    const requested = [];
    const configuredModel = bindConfiguredOpenAIResponsesModel(models, alpha);
    const gateway = createOpenAIResponsesGateway({
      ...options,
      configuredModel,
      async fetchImpl(target, init) {
        requested.push(inspectRequest(target, init, alpha).model);
        return reply();
      }
    });
    await assert.rejects(gateway.next({ messages: [user], tools: [] }), { code });
    assert.deepEqual(requested, [alpha]);
  }
});
