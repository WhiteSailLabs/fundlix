import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { prepareScheduledSmtp } from '../../dist/src/schedule/smtp.mts';

assert.notEqual(process.geteuid(), 0);
const directory = process.env.CREDENTIALS_DIRECTORY;
const path = join(directory, 'fundlix-scheduled-smtp-password');
const stat = statSync(path);
assert.ok(readFileSync(path, 'utf8') === 'synthetic-smtp-fixture');
console.log(
  'Synthetic LoadCredential',
  stat.uid === 0 ? 'system' : 'service',
  (stat.mode & 0o7777).toString(8)
);
const adapter = prepareScheduledSmtp({
  CREDENTIALS_DIRECTORY: directory,
  ETF_SCHEDULED_SMTP_PASSWORD_SOURCE: 'systemd',
  ETF_SCHEDULED_SMTP_ENABLED: '1',
  ETF_SCHEDULED_SMTP_HOST: 'localhost',
  ETF_SCHEDULED_SMTP_TLS: 'implicit',
  ETF_SCHEDULED_SMTP_FROM: 'sender@example.invalid',
  ETF_SCHEDULED_SMTP_USER: 'fixture',
  ETF_SCHEDULED_SMTP_VERIFIED_TO: 'owner@example.invalid',
  ETF_SCHEDULED_SMTP_VERIFIED_TO_VERSION: 'fixture-1'
});
assert.equal(adapter.resolveDestination().address, 'owner@example.invalid');
console.log('Mounted SMTP input validated without dispatch');
