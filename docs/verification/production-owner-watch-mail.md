# Managed Owner Web: Watch mail consent without SMTP access

This opt-in does not configure a relay. It exposes ordinary per-Watch mail
consent to the existing authenticated, single-Owner production account site.
The Web does not load relay credentials, start the scheduled Worker, or send
mail; the role, sign-in, project binding, and Watch consent validation stay
unchanged. By default, nothing changes.

After separately verifying the approved dedicated Worker relay and its
recipient, an operator may configure the same already-verified address and
revision on both roles using `ETF_SCHEDULED_SMTP_VERIFIED_TO` and
`ETF_SCHEDULED_SMTP_VERIFIED_TO_VERSION`. Set
`ETF_OWNER_WATCH_MAIL_CONSENT_ENABLED=1` only for the production Account Web
role. Leave the Worker SMTP host and authentication material out of Web's
configuration. Do not accept user-supplied recipients from the browser. This
feature does not support a digest or cross-account mailing.

Use the same `ETF_DAILY_WATCH_EMAIL_CONTENT` on Web and Worker. Default is
`text`; for `full-report`, Worker's
`ETF_DAILY_WATCH_EMAIL_OWNER_ORIGIN` must exactly match the authenticated
Account Web origin. A different address, recipient revision, or full-report
origin/mode requires a new Owner confirmation and cannot silently reuse the
old destination. Verify the single real Worker and existing relay separately;
a consent-only Web view does not prove that any message was sent or received.

Verify in the normal authenticated UI: the Watch should list the masked
recipient, and enabling mail requires confirming it before saving. Verify the
next natural occurrence, its original report, and actual receipt separately.
Do not replay old occurrences or enable a second Worker.
