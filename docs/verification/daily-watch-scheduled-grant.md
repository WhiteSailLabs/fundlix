# Daily Watch scheduled grant: migration checklist

Issue #663 is not implemented end to end by the pure policy module. No new
permission, database change, model dispatch, or delivery is enabled by this
first slice.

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

`test/daily-scheduled-grant.test.mjs` covers only policy-level decisions and a
serialized grant readback. It cannot establish old Worker exclusion,
transactional accounting, restart safety or delivery suppression. Those remain
explicitly unverified until the Worker and the ledger are wired to this policy.
