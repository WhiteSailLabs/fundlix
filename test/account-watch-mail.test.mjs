import assert from 'node:assert/strict';
import test from 'node:test';
import { productionAccountWatchMail } from '../src/account/watch-mail.mts';
import { prepareScheduledSmtp } from '../src/schedule/smtp.mts';
import { prepareFullWatchEmail } from '../src/schedule/report-email.mts';

const binding = {
  environment: 'production',
  ownerCount: 1,
  origin: 'https://agent.example.test'
};
const consent = Object.freeze({
  FUNDLIX_OWNER_ENVIRONMENT: 'production',
  ETF_OWNER_WATCH_MAIL_CONSENT_ENABLED: '1',
  ETF_SCHEDULED_SMTP_VERIFIED_TO: 'recipient@example.test',
  ETF_SCHEDULED_SMTP_VERIFIED_TO_VERSION: 'recipient-v1'
});

test('managed Web stays off unless the operator explicitly opts in', () => {
  const { ETF_OWNER_WATCH_MAIL_CONSENT_ENABLED: _optIn, ...ambient } = consent;
  assert.equal(productionAccountWatchMail(ambient, binding), undefined);
  assert.equal(
    productionAccountWatchMail(
      {
        ...consent,
        ETF_OWNER_WATCH_MAIL_CONSENT_ENABLED: '0'
      },
      binding
    ),
    undefined
  );
});

test('recipient-only Web and original transport independently derive the same version', () => {
  const web = productionAccountWatchMail(consent, binding);
  const worker = prepareScheduledSmtp({
    ...consent,
    ETF_SCHEDULED_SMTP_ENABLED: '1',
    ETF_SCHEDULED_SMTP_HOST: 'relay.example.test',
    ETF_SCHEDULED_SMTP_TLS: 'starttls',
    ETF_SCHEDULED_SMTP_FROM: 'notify@example.test',
    ETF_SCHEDULED_SMTP_USER: 'synthetic-worker',
    ETF_SCHEDULED_SMTP_PASSWORD: 'synthetic-must-not-enter-web'
  });
  assert.deepEqual(web.destination, worker.resolveDestination());
  assert.deepEqual(Object.keys(web).sort(), ['destination', 'fullWatch']);
  assert.equal(web.fullWatch, undefined);
  assert.doesNotMatch(JSON.stringify(web), /relay[.]example|synthetic-(must|worker)|notify@/);
  assert.throws(() => prepareScheduledSmtp({ ...consent, ETF_SCHEDULED_SMTP_ENABLED: '1' }), {
    code: 'SCHEDULED_SMTP_CONFIG_INVALID'
  });
  for (const changed of [
    { ETF_SCHEDULED_SMTP_VERIFIED_TO: 'another@example.test' },
    { ETF_SCHEDULED_SMTP_VERIFIED_TO_VERSION: 'recipient-v2' }
  ]) {
    assert.notEqual(
      productionAccountWatchMail({ ...consent, ...changed }, binding).destination.version,
      worker.resolveDestination().version
    );
  }
  const full = productionAccountWatchMail(
    {
      ...consent,
      ETF_DAILY_WATCH_EMAIL_CONTENT: 'full-report'
    },
    binding
  );
  assert.deepEqual(
    full.fullWatch,
    prepareFullWatchEmail({
      recipient: worker.resolveDestination(),
      origin: binding.origin
    })
  );
  assert.notEqual(full.fullWatch.destination.version, web.destination.version);
});

test('rejects an enabled declaration for non-production, multiple owners, or no valid recipient', () => {
  for (const target of [
    { ...binding, environment: 'stage' },
    { ...binding, environment: undefined },
    { ...binding, ownerCount: 2 }
  ]) {
    assert.throws(() => productionAccountWatchMail(consent, target), {
      code: 'ACCOUNT_WATCH_MAIL_CONFIG'
    });
  }
  for (const extra of [
    { FUNDLIX_OWNER_ENVIRONMENT: 'stage' },
    { ETF_SCHEDULED_SMTP_VERIFIED_TO: 'not-a-mailbox' },
    { ETF_SCHEDULED_SMTP_VERIFIED_TO_VERSION: undefined },
    { ETF_DAILY_DIGEST_ENABLED: '1' },
    { ETF_DAILY_WATCH_EMAIL_CONTENT: 'other' },
    { ETF_OWNER_WATCH_MAIL_CONSENT_ENABLED: 'true' }
  ]) {
    assert.throws(() => productionAccountWatchMail({ ...consent, ...extra }, binding), {
      code: 'ACCOUNT_WATCH_MAIL_CONFIG'
    });
  }
});
