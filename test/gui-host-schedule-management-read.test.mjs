import test from 'node:test';
import assert from 'node:assert/strict';
import { readScheduleManagement } from '../src/gui-host/schedule-management-read.mts';

const url = '/api/schedule-management';
const origin = 'https://example.test';
const versions = { emailVersion: null, configVersion: null, digestVersion: null };
const reject = (status, code) => {
  throw Object.assign(new Error(code), { status });
};
const options = { accountDaily: null, versions, reject, digestAvailable: false };
test('account reads are scoped, ordered and project only public schedule fields', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-23T00:00:00Z') });
  const calls = [];
  const row = {
    id: 'r',
    enabled: true,
    timeZone: 'Asia/Shanghai',
    localTime: '09:00',
    history: [],
    question: 'private fixture'
  };
  const records = [
    row,
    { ...row, id: 'x', onceOn: '2000-01-01' },
    { ...row, id: 'y', onceOn: '2099-12-31' }
  ];
  const accountDaily = {
    list: async (v) => {
      assert.deepEqual(v, versions);
      calls.push('list');
      return records;
    },
    digest: {
      describe: async () => {
        calls.push('describe');
        return { localTime: null };
      }
    },
    workerActive: async () => {
      calls.push('worker');
      return true;
    }
  };
  const req = { method: 'GET', headers: {} };
  const result = await readScheduleManagement(req, url, origin, {
    ...options,
    accountDaily,
    available: () => assert.fail('unexpected fallback')
  });
  assert.equal(result.status, 200);
  assert.deepEqual(calls, ['list', 'describe', 'worker']);
  assert.deepEqual(
    result.body.items.map((item) => item.state),
    ['enabled', 'missed', 'confirmed']
  );
  assert.deepEqual(
    result.body.items.slice(1).map((item) => item.capabilities.cancel),
    [false, true]
  );
  assert.doesNotMatch(JSON.stringify(result), /private fixture/);
});
test('unavailable host wins over method; unavailable storage is not converted to an empty list', async () => {
  const request = { method: 'POST', headers: { cookie: 'synthetic' } };
  const ports = {
    ...options,
    scheduleManagement: { handle: () => assert.fail('unexpected read') }
  };
  await assert.rejects(
    readScheduleManagement(request, url, origin, { ...ports, available: async () => false }),
    { status: 404 }
  );
  await assert.rejects(
    readScheduleManagement(request, url, origin, { ...ports, available: async () => true }),
    { status: 405 }
  );
  const result = await readScheduleManagement({ ...request, method: 'GET' }, url, origin, {
    ...ports,
    available: async () => true,
    scheduleManagement: {
      handle: async () =>
        new Response('offline', { status: 503, headers: { 'content-type': 'text/plain' } })
    }
  });
  assert.equal(result.status, 503);
  assert.equal(result.body.toString(), 'offline');
  assert.equal(result.type, 'text/plain');
});
