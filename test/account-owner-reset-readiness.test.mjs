import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectOwnerResetReadiness } from '../src/account/owner-reset-readiness.mts';

const now = Date.UTC(2026, 11, 21, 7);
const target = {
  environment: 'stage',
  origin: 'https://stage.example.test',
  storeId: '11111111-1111-1111-1111-111111111111',
  subject: 'owner-original-subject',
  projectId: '22222222-2222-2222-2222-222222222222',
  configSha256: 'a'.repeat(64)
};
const proof = { target, generation: 'b'.repeat(64), observedAt: now - 1000, expiresAt: now + 1000 };
const maintenance = {
  ...proof,
  ingressFenced: true,
  loginIssuersDrained: true,
  coveredAllLoginIssuers: true,
  heldUntilCompletion: true
};
const database = {
  ...proof,
  ownerBindings: 1,
  credentialRows: 1,
  passwordPresent: true,
  restrictedResetRole: true,
  newSessionWritersFenced: true,
  activePreviousWriterSessions: 0
};
const inspect = (m, db, t = target) => inspectOwnerResetReadiness(t, m, db, now);

test('two fresh matching maintenance observations are reviewable but never enable a reset', () => {
  const out = inspect(maintenance, database);
  assert.deepEqual(out, { status: 'REVIEW_READY', blocker: null, resetEnabled: false });
  assert(!JSON.stringify(out).includes(target.subject));
  assert(!JSON.stringify(out).includes(target.projectId));
});

test('gateway maintenance alone does not fence all old or concurrent login writers', () => {
  for (const changes of [
    { loginIssuersDrained: false },
    { ingressFenced: false },
    { coveredAllLoginIssuers: false },
    { heldUntilCompletion: false },
    { expiresAt: now },
    { observedAt: now + 1 },
    { expiresAt: now + 300001 }
  ])
    assert.equal(
      inspect({ ...maintenance, ...changes }, database).blocker,
      'ACCOUNT_RESET_LOGIN_DRAIN_UNVERIFIED'
    );
  assert.equal(inspect(maintenance, undefined).blocker, 'ACCOUNT_RESET_DATABASE_FENCE_UNVERIFIED');
  assert.equal(
    inspect(maintenance, { ...database, generation: 'c'.repeat(64) }).blocker,
    'ACCOUNT_RESET_DATABASE_FENCE_UNVERIFIED'
  );
  for (const changes of [{ newSessionWritersFenced: false }, { activePreviousWriterSessions: 1 }])
    assert.equal(
      inspect(maintenance, { ...database, ...changes }).blocker,
      'ACCOUNT_RESET_OLD_LOGIN_WRITER_UNFENCED'
    );
});

test('any changed environment, origin, credential uniqueness, subject, store or Project fails closed', () => {
  for (const replacement of [
    { environment: 'production' },
    { origin: 'https://other.example.test' },
    { subject: 'owner-substitute' },
    { projectId: target.storeId },
    { storeId: target.projectId },
    { configSha256: 'd'.repeat(64) }
  ]) {
    assert.equal(
      inspect(maintenance, { ...database, target: { ...target, ...replacement } }).blocker,
      'ACCOUNT_RESET_DATABASE_FENCE_UNVERIFIED'
    );
  }
  for (const changes of [
    { ownerBindings: 0 },
    { ownerBindings: 2 },
    { credentialRows: 0 },
    { credentialRows: 2 },
    { passwordPresent: false }
  ])
    assert.equal(
      inspect(maintenance, { ...database, ...changes }).blocker,
      'ACCOUNT_RESET_ORIGINAL_OWNER_UNVERIFIED'
    );
  assert.equal(
    inspect(maintenance, { ...database, restrictedResetRole: false }).blocker,
    'ACCOUNT_RESET_ROLE_UNVERIFIED'
  );
  assert.equal(
    inspect(maintenance, database, { ...target, origin: 'http://stage.example.test' }).blocker,
    'ACCOUNT_RESET_TARGET_INVALID'
  );
});
