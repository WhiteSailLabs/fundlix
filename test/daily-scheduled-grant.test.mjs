import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDailyScheduledGrant,
  permitsScheduledGrantCall
} from '../src/gui-host/daily-scheduled-grant.mts';

const confirmed = Date.parse('2030-05-12T08:00:00Z');
const scheduled = confirmed + 60_000;
const expiry = confirmed + 3_600_000;
const scope = Object.freeze({
  ownerId: 'fixture-owner',
  projectId: 'fixture-project',
  configRevision: 'config:revision-4',
  watchId: 'fixture-watch',
  watchRevision: 'watch:revision-9',
  route: 'responses/profile-one',
  model: 'fixture/model-a'
});
const request = {
  grantId: 'fixture-grant',
  startsAtMs: scheduled,
  expiresAtMs: expiry,
  maxCalls: 2
};
const issue = (options = {}, time = confirmed, cap = 2) =>
  createDailyScheduledGrant(scope, { ...request, ...options }, time, cap);

test('grant creation only accepts explicit bounded future research-only inputs', () => {
  const grant = issue();
  assert.ok(grant);
  assert.ok(Object.isFrozen(grant));
  assert.equal(grant.delivery, 'research-only');
  assert.equal(grant.model, scope.model);
  assert.equal(issue({ startsAtMs: confirmed }), null);
  assert.equal(issue({ expiresAtMs: scheduled }), null);
  assert.equal(issue({ maxCalls: 3 }), null);
  assert.equal(issue({ maxCalls: 0 }), null);
  assert.equal(issue({ delivery: 'email' }), null);
  assert.equal(issue({ startsAtMs: confirmed + 31 * 86_400_000 }), null);
  assert.equal(issue({ expiresAtMs: confirmed + 91 * 86_400_000 }), null);
});

test('the hosted route keeps its exact versioned ID through grant creation and dispatch', () => {
  const hosted = { ...scope, route: 'owner-responses@1' };
  const grant = createDailyScheduledGrant(hosted, request, confirmed, 2);
  assert.ok(grant);
  assert.equal(grant.route, hosted.route);
  assert.equal(permitsScheduledGrantCall(hosted, grant, grant, scheduled, scheduled, 1), true);
  const differentRoute = { ...hosted, route: 'owner-responses@2' };
  assert.equal(createDailyScheduledGrant(differentRoute, request, confirmed, 2), null);
  assert.equal(
    permitsScheduledGrantCall(differentRoute, grant, grant, scheduled, scheduled, 1),
    false
  );
  assert.equal(
    createDailyScheduledGrant(hosted, { ...request, grantId: hosted.route }, confirmed, 2),
    null
  );
});

test('a cold read preserves the original scope and respects the durable ordinal and time window', () => {
  const original = issue();
  assert.ok(original);
  const cold = JSON.parse(JSON.stringify(original));
  assert.ok(permitsScheduledGrantCall(scope, cold, original, scheduled, scheduled, 1));
  assert.ok(permitsScheduledGrantCall(scope, cold, original, scheduled, scheduled + 1, 2));
  assert.equal(permitsScheduledGrantCall(scope, cold, original, scheduled, scheduled, 3), false);
  assert.equal(permitsScheduledGrantCall(scope, cold, original, scheduled, scheduled, 0), false);
  assert.equal(
    permitsScheduledGrantCall(scope, cold, original, scheduled, scheduled + 30 * 60_000, 1),
    false
  );
  assert.equal(permitsScheduledGrantCall(scope, cold, original, expiry - 1, expiry, 1), false);
  assert.equal(
    permitsScheduledGrantCall(scope, cold, original, scheduled - 1, scheduled, 1),
    false
  );
});

test('revocation, renewal and a modified Watch or environment cannot authorize the existing claim', () => {
  const original = issue();
  assert.ok(original);
  const renewed = issue({ grantId: 'fixture-renewed-grant' }, confirmed + 1);
  assert.ok(renewed);
  for (const changed of [
    { ...scope, ownerId: 'different-owner' },
    { ...scope, projectId: 'different-project' },
    { ...scope, configRevision: 'changed-config' },
    { ...scope, watchId: 'different-watch' },
    { ...scope, watchRevision: 'watch:revision-10' },
    { ...scope, route: 'responses/profile-two' },
    { ...scope, model: 'fixture/model-b' }
  ])
    assert.equal(
      permitsScheduledGrantCall(changed, original, original, scheduled, scheduled, 1),
      false
    );
  for (const current of [
    null,
    renewed,
    { ...original, delivery: 'digest' },
    { ...original, expiresAtMs: expiry + 1 }
  ])
    assert.equal(
      permitsScheduledGrantCall(scope, current, original, scheduled, scheduled, 1),
      false
    );
  assert.ok(permitsScheduledGrantCall(scope, renewed, renewed, scheduled, scheduled, 1));
});
