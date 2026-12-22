# Daily Watch scheduled grant: migration checklist

This capability is disabled by default. The policy and optional ledger do not
alone authorize provider traffic. The first supported host is an existing
authenticated Owner Responses workspace with one allowed model request per Run
and no owner data or tool connectivity. The grant binds its already configured
model; no model route or credential is set by the request.

The historical reference at `d08c27b01895216350aef105e26acab3033a4814`
has the optional SQL migration, Watch approval/revocation, an occurrence
binding and a send-time check. The current main host and ledger separately
support the one-occurrence synthetic approval. The old host predates later
changes in scheduler coordination, model configuration and daily follow-ups.
Do not copy the whole host or reintroduce a fixed provider.

| Part | Boundary that must be verified |
| --- | --- |
| Issue or renew | Only an explicitly approved future interval and bounded limit. Bind owner, project, Watch definition revision, environment configuration, provider route and model. Renewing does not change a previous occurrence's frozen authority. |
| Claim | One transaction validates the current stored grant, captures the original binding, and reserves its durable ordinal. No active approval must not fall back to another provider for a Watch that opted into this route. Unrelated Watches retain their current behavior. |
| Dispatch | Re-read the original/current binding immediately before native transport. Refuse changed, revoked, expired and exhausted authority. A missing response, restart, or unknown settlement must not dispatch again. |
| Delivery | An occurrence bound as research-only stays out of both per-Watch email and digest, including later opt-in and send-time rechecks; it remains visible in the workspace. |
| Storage | Qualify two workers, old worker behavior, cold restart and concurrent revoke/renew on a disposable PostgreSQL schema; no production roles, credentials, jobs or mail. |

`test/daily-scheduled-grant.test.mjs` covers policy-level decisions and
serialized grant readback. The PostgreSQL Daily Watch ledger suite additionally
checks the guarded legacy claim, one atomic ordinal, pre-dispatch scope and
revocation, two competing consumers, cold ledger reopen and digest exclusion.
The optional SQL is applied to the qualification database by
`scripts/acceptance/v118-postgres.sh`. The hosted Owner fixture in
`test/postgres-runtime-owner-openai-primary.test.mjs` exercises the API and
Worker against a synthetic Responses adapter, without an external model or mail.
Run the PostgreSQL qualification and check its result rather than treating
locally skipped database tests as passed. Never apply the migration as a
workaround on a running service.

## Self-hosted installation

The release includes `dist/scripts/deploy/postgres-daily-scheduled-grant.sql`.
Only installations enabling scheduled grants need this additional migration.
Stop the scheduled Worker before upgrading. After the Daily Watch schema is
installed, apply the migration once as the migration owner with the existing
`runtime_role` parameter. Upgrade Web and Worker together before granting
access. Installing the SQL alone does not enable the feature. Keep the ledger
and its guard triggers intact on rollback to prevent an old Worker claiming
an opted-in Watch without checking its grant.

## Opt-in API

For the qualified profile, set `ETF_GUI_DAILY_WATCH_RESEARCH_GRANTS=1` on both
the authenticated Owner Web and the single scheduled Worker. A GET on
`/api/daily-watch/<watch-id>/research-grant` returns the effective route, the
Watch revision, the current active grant ID and the current Owner confirmation
token. The feature does not add a public endpoint or read credentials.

An authenticated same-origin POST to that path must include `consentToken`,
`watchRevision`, `activeGrantId` and `approval`. An approval contains a new
opaque `grantId`, `startsAtMs` and `expiresAtMs` as Unix milliseconds, and
`maxCalls` (at most 30 across its Watch occurrences). Start and end must be
future, bounded times; a Watch with email/digest enabled is not eligible.
Submit `approval: null` with the current revision and active ID to revoke.
Renewal uses a distinct grant ID and the current confirmation state. Turning
the feature off or revoking an opted-in Watch never resumes its unbound route.

The Worker stores exactly one immutable occurrence identity and checks the
current grant through the native admission hook before provider dispatch.
Research-only occurrences are excluded from both direct and digest mail.
Their completed answers remain available in the Owner workspace. A manually
reopened Run without the original Worker callback cannot dispatch again.
