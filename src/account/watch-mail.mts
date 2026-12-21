import { prepareFullWatchEmail } from '../schedule/report-email.mts';
import { scheduledSmtpRecipient } from '../schedule/smtp.mts';
import { fail } from './auth-engine.mts';

// A verified recipient declaration, not a relay. Never read or give the Web
// mount SMTP credentials, endpoint, transport, or dispatch authority.
export function productionAccountWatchMail(
  env: Readonly<NodeJS.ProcessEnv>,
  binding: { environment?: 'stage' | 'production'; ownerCount: number; origin: string }
) {
  if (
    env.ETF_OWNER_WATCH_MAIL_CONSENT_ENABLED === undefined ||
    env.ETF_OWNER_WATCH_MAIL_CONSENT_ENABLED === '0'
  )
    return undefined;
  if (
    env.ETF_OWNER_WATCH_MAIL_CONSENT_ENABLED !== '1' ||
    binding.environment !== 'production' ||
    env.FUNDLIX_OWNER_ENVIRONMENT !== 'production' ||
    binding.ownerCount !== 1 ||
    (env.ETF_DAILY_DIGEST_ENABLED !== undefined && env.ETF_DAILY_DIGEST_ENABLED !== '0')
  )
    fail('ACCOUNT_WATCH_MAIL_CONFIG');

  const mode = env.ETF_DAILY_WATCH_EMAIL_CONTENT ?? 'text';
  if (mode !== 'text' && mode !== 'full-report') fail('ACCOUNT_WATCH_MAIL_CONFIG');
  try {
    const destination = scheduledSmtpRecipient(
      env.ETF_SCHEDULED_SMTP_VERIFIED_TO,
      env.ETF_SCHEDULED_SMTP_VERIFIED_TO_VERSION
    );
    const fullWatch =
      mode === 'full-report'
        ? prepareFullWatchEmail({ recipient: destination, origin: binding.origin })
        : undefined;
    return Object.freeze({ destination, fullWatch });
  } catch {
    fail('ACCOUNT_WATCH_MAIL_CONFIG');
  }
}
