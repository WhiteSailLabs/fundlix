import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ownerDataAuthority, ownerDataExtensions } from '../src/data/owner-readonly.mjs';
import { readPostgresAccountSiteConfig } from '../src/account/postgres-workspace.mts';

const projectId = '11111111-1111-4111-8111-111111111111';
const configSha256 = 'a'.repeat(64);
const on = '2026-12-19';
const source = `https://markets.newyorkfed.org/api/rates/secured/sofr/search.json?startDate=${on}&endDate=${on}`;
const callId = 'call_sofr_one';
const accountConfig = (patch = {}) => ({
  origin: 'https://owner.example',
  projectRoot: '/srv/projects',
  secretFile: '/srv/secret',
  databaseUrlFile: '/srv/db-url',
  storeId: '33333333-3333-4333-8333-333333333333',
  port: 0,
  owners: [{ subject: 'owner', projectId }],
  ownerOpenAI: { environment: 'stage', configSha256, liveConfigFile: '/srv/live.json' },
  ownerData: { profile: 'fundlix-public-sofr@1', environment: 'stage', projectId, configSha256 },
  ...patch
});
function extensions({ signal, fetchImpl } = {}, runId = 'run_sofr_one') {
  const authority = ownerDataAuthority({ projectId, configSha256, signal, fetchImpl });
  return ownerDataExtensions(authority, { projectId, configSha256, runId, signal });
}
const named = (tools, name) => tools.find((tool) => tool.name === name);
function transport(body, { status = 200, before = () => {} } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    before(options);
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' }
    });
  };
  return { fetchImpl, calls };
}

test('Account config opts in only with a matching owner environment, Project and digest', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'owner-data-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let sequence = 0;
  async function read(value) {
    const path = join(dir, `config-${sequence++}.json`);
    await writeFile(path, JSON.stringify(value), { mode: 0o600 });
    return readPostgresAccountSiteConfig(path);
  }
  assert.equal((await read(accountConfig())).ownerData.environment, 'stage');
  assert.equal(
    (
      await read(
        accountConfig({
          ownerOpenAI: { ...accountConfig().ownerOpenAI, environment: 'production' },
          ownerData: { ...accountConfig().ownerData, environment: 'production' }
        })
      )
    ).ownerData.environment,
    'production'
  );
  for (const patch of [
    { ownerData: { ...accountConfig().ownerData, environment: 'production' } },
    {
      ownerData: { ...accountConfig().ownerData, projectId: '22222222-2222-4222-8222-222222222222' }
    },
    { ownerData: { ...accountConfig().ownerData, configSha256: 'b'.repeat(64) } },
    { ownerData: { ...accountConfig().ownerData, extra: 'https://example.invalid' } },
    { ownerOpenAI: undefined }
  ]) {
    const value = accountConfig(patch);
    if (patch.ownerOpenAI === undefined) delete value.ownerOpenAI;
    await assert.rejects(read(value), { code: 'ACCOUNT_OWNER_DATA_CONFIG' });
  }
});

test('exports only exact same-Project read-only search, describe, and query tools', () => {
  const tools = extensions();
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['search_data', 'describe_data', 'query_data']
  );
  const search = named(tools, 'search_data');
  const describe = named(tools, 'describe_data');
  const query = named(tools, 'query_data');
  assert.deepEqual(query.parameters.required, ['handle', 'on']);
  assert.equal(query.parameters.additionalProperties, false);
  assert.deepEqual(
    search.execute({ text: 'SOFR' }).items.map((item) => item.metric),
    ['rates.sofr']
  );
  assert.deepEqual(search.execute({ text: 'rates', offset: 1 }), { items: [], next: null });
  const descriptor = search.execute({ text: '' }).items[0];
  assert.equal(describe.execute({ handle: descriptor.handle }).source, undefined);
  assert.equal(descriptor.unit, 'percent');
  assert.equal(descriptor.subject, 'New York Fed: Secured Overnight Financing Rate');
  assert.throws(
    () => describe.execute({ handle: descriptor.handle, url: 'https://example.invalid' }),
    /INVALID_QUERY/
  );
  assert.throws(
    () => query.validate({ handle: descriptor.handle, on, knownBy: on }),
    /INVALID_QUERY/
  );
});

test('uses the official Data SDK decoder for exactly one fixed-date SOFR read', async () => {
  const { fetchImpl, calls } = transport({
    refRates: [{ type: 'SOFR', effectiveDate: on, percentRate: 5.31 }]
  });
  const [search, , query] = extensions({ fetchImpl });
  const handle = search.execute({ text: '' }).items[0].handle;
  const value = await query.execute({ handle, on }, { callId });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, source);
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(value.status, 'available');
  assert.equal(value.value, '5.31');
  assert.equal(value.observedOn, on);
  assert.equal(value.source.reference, source);
  assert.equal(value.source.identityEvidence, 'verified-response');
  await assert.rejects(
    query.execute({ handle, on }, { callId: 'call_repeat' }),
    /OWNER_DATA_BUDGET/
  );
  assert.equal(calls.length, 1);
});

test('keeps an exact-date missing response missing and never substitutes another day', async () => {
  const { fetchImpl, calls } = transport({ refRates: [] });
  const [search, , query] = extensions({ fetchImpl });
  const handle = search.execute({ text: '' }).items[0].handle;
  const result = await query.execute({ handle, on }, { callId });
  assert.equal(calls.length, 1);
  assert.equal(result.status, 'missing');
  assert.equal(result.observedOn, null);
  assert.equal(result.value, null);
});

test('rejects altered SDK source results and provider failures without retry', async () => {
  const { fetchImpl, calls } = transport({
    refRates: [{ type: 'SOFR', effectiveDate: '2026-12-18', percentRate: 5.3 }]
  });
  const [search, , query] = extensions({ fetchImpl });
  const handle = search.execute({ text: '' }).items[0].handle;
  await assert.rejects(
    query.execute({ handle, on }, { callId }),
    /OWNER_DATA_SOURCE_UNAVAILABLE|OWNER_DATA_SOURCE_INVALID/
  );
  assert.equal(calls.length, 1);

  const failed = transport({ error: true }, { status: 503 });
  const [search2, , query2] = extensions({ fetchImpl: failed.fetchImpl }, 'run_failed_source');
  const handle2 = search2.execute({ text: '' }).items[0].handle;
  await assert.rejects(
    query2.execute({ handle: handle2, on }, { callId }),
    /OWNER_DATA_SOURCE_UNAVAILABLE/
  );
  assert.equal(failed.calls.length, 1);
});

test('binds authority and extensions to one exact Project, config digest, and Run', async () => {
  const authority = ownerDataAuthority({ projectId, configSha256 });
  assert.throws(
    () =>
      ownerDataExtensions(authority, {
        projectId: '22222222-2222-4222-8222-222222222222',
        configSha256,
        runId: 'run_x'
      }),
    /OWNER_DATA_BINDING_MISMATCH/
  );
  assert.throws(
    () =>
      ownerDataExtensions(authority, {
        projectId,
        configSha256: 'b'.repeat(64),
        runId: 'run_x'
      }),
    /OWNER_DATA_BINDING_MISMATCH/
  );
  assert.throws(
    () => ownerDataAuthority({ projectId, configSha256, fetchImpl: 'not-a-function' }),
    /OWNER_DATA_AUTHORITY_INVALID/
  );
  assert.throws(
    () => ownerDataExtensions({}, { projectId, configSha256, runId: 'run_x' }),
    /OWNER_DATA_AUTHORITY_REQUIRED/
  );
});

test('rechecks owner and run cancellation before and after the source request', async () => {
  const owner = new AbortController();
  const pending = new AbortController();
  const pendingTransport = transport(
    { refRates: [{ type: 'SOFR', effectiveDate: on, percentRate: 5.3 }] },
    { before: () => pending.abort(new Error('run stopped')) }
  );
  const [search, , query] = extensions(
    { signal: owner.signal, fetchImpl: pendingTransport.fetchImpl },
    'run_cancelled'
  );
  const handle = search.execute({ text: '' }).items[0].handle;
  await assert.rejects(
    query.execute({ handle, on }, { callId, signal: pending.signal }),
    /run stopped/
  );
  assert.equal(pendingTransport.calls.length, 1);

  const revoked = new AbortController();
  const [search2, , query2] = extensions({ signal: revoked.signal }, 'run_revoked');
  const handle2 = search2.execute({ text: '' }).items[0].handle;
  revoked.abort();
  assert.throws(() => search2.execute({ text: '' }), /OWNER_DATA_ACCESS_REVOKED/);
  await assert.rejects(
    query2.execute({ handle: handle2, on }, { callId }),
    /OWNER_DATA_ACCESS_REVOKED/
  );
});

test('rejects non-single-day and arbitrary handle query inputs before transport', async () => {
  const { fetchImpl, calls } = transport({ refRates: [] });
  const [search, , query] = extensions({ fetchImpl }, 'run_invalid');
  const handle = search.execute({ text: '' }).items[0].handle;
  assert.throws(
    () => query.execute({ handle, on: '2026-02-30' }, { callId }),
    /OWNER_DATA_INVALID_QUERY/
  );
  assert.throws(
    () => query.execute({ handle, on, from: on }, { callId }),
    /OWNER_DATA_INVALID_QUERY/
  );
  await assert.rejects(
    query.execute({ handle: 'other', on }, { callId }),
    /OWNER_DATA_UNKNOWN_HANDLE/
  );
  assert.equal(calls.length, 0);
});

test('planning exposes schemas without any usable reader and rebinding cannot repeat a request', async () => {
  const scope = { projectId, configSha256, runId: 'run_cold' };
  const plan = ownerDataExtensions(undefined, scope);
  assert.throws(() => plan[0].execute({ text: 'SOFR' }), /OWNER_DATA_AUTHORITY_REQUIRED/);
  const { fetchImpl, calls } = transport({ refRates: [] });
  const authority = ownerDataAuthority({ projectId, configSha256, fetchImpl });
  const tools = ownerDataExtensions(authority, scope);
  assert.deepEqual(
    plan.map((t) => t.parameters),
    tools.map((t) => t.parameters)
  );
  const handle = tools[0].execute({ text: 'SOFR' }).items[0].handle;
  await tools[2].execute({ handle, on }, { callId });
  const rebound = ownerDataExtensions(authority, scope);
  await assert.rejects(
    rebound[2].execute({ handle, on }, { callId: 'call_other' }),
    /OWNER_DATA_BUDGET/
  );
  assert.equal(calls.length, 1);
});

test('authorities remain private to the store that created them', async () => {
  const { createAuthorityStore } = await import('../src/data/owner-authority.mts');
  const a = createAuthorityStore();
  const b = createAuthorityStore();
  const handle = a.ownerDataAuthority({ projectId, configSha256 });
  assert.equal(a.checkBinding(handle, projectId, configSha256).projectId, projectId);
  assert.throws(() => b.checkBinding(handle, projectId, configSha256), {
    code: 'OWNER_DATA_AUTHORITY_REQUIRED'
  });
});
