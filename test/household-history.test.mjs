import test from 'node:test';
import assert from 'node:assert/strict';
import {
  openHouseholdHistory,
  maxHouseholdEvents,
  householdHttpStatus,
  householdError
} from '../src/household/history.mts';

const fake = (rows) => {
  const writes = [];
  let reject = false;
  return {
    writes,
    rejectNext() {
      reject = true;
    },
    async query(sql, params) {
      if (sql.startsWith('SELECT')) {
        assert.match(sql, /ORDER BY sequence LIMIT \$1$/);
        assert.deepEqual(params, [maxHouseholdEvents + 1]);
        return { rows };
      }
      if (reject) {
        reject = false;
        throw new Error('test: no write');
      }
      writes.push(params);
      return { rows: [] };
    }
  };
};
test('append uses stored sequence, even after gaps or a failed append', async () => {
  const tx = fake([{ sequence: 7, payload: 'old' }]);
  const log = await openHouseholdHistory(tx);
  tx.rejectNext();
  await assert.rejects(log.append('fail'));
  await log.append('first');
  await log.append('second');
  assert.deepEqual(
    tx.writes.map(([sequence]) => sequence),
    [8, 9]
  );
  assert.deepEqual(log.events, ['old', 'first', 'second']);
});
test('admission is bounded and full histories stay readable; never replay a partial history', async () => {
  const rows = Array.from({ length: maxHouseholdEvents }, (_, i) => ({
    sequence: i + 1,
    payload: 0
  }));
  const log = await openHouseholdHistory(fake(rows));
  assert.equal(log.events.length, maxHouseholdEvents);
  await assert.rejects(log.append(1), { code: 'HOUSEHOLD_CAPACITY' });
  const almostFull = await openHouseholdHistory(fake(rows.slice(1)));
  assert.throws(() => almostFull.reserve(3), { code: 'HOUSEHOLD_CAPACITY' });
  await assert.rejects(openHouseholdHistory(fake([...rows, rows[0]])), {
    code: 'HOUSEHOLD_CAPACITY'
  });
});
test('household HTTP status preserves failure class without leaking details', () => {
  for (const [code, status] of [
    ['DENIED', 403],
    ['REVOKED', 410],
    ['UNAVAILABLE', 503],
    ['INVALID', 400],
    ['CONFLICT', 409],
    ['CAPACITY', 503]
  ])
    assert.equal(householdHttpStatus(householdError(code, 'internal detail')), status);
  assert.equal(householdHttpStatus({ code: 'POSTGRES_UNAVAILABLE' }), 503);
  assert.equal(householdHttpStatus(new Error('unknown')), 403);
});
