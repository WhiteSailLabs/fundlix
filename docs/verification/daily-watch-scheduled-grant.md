# Daily Watch scheduled grant: migration checklist

Issue #663 is not implemented end to end. The pure policy and optional ledger
capability do not authorize provider traffic. The existing Worker does not yet
request the scheduled route or consume its dispatch reservation; no migration
is applied by ordinary startup.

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
The optional SQL is applied only to the qualification database by
`scripts/acceptance/v118-postgres.sh`. The ledger tests do not establish actual
Worker transport or mail adapter behavior; those remain unverified until the
Worker is wired to this policy. Never apply the migration as a workaround on a
running service: it must be introduced through the normal controlled deployment.
