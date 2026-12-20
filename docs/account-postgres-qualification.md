# The PostgreSQL account Workspace

The supported account CLI uses PostgreSQL for identity and mounts only previously prepared PostgreSQL Workspaces. All three commands require explicit PostgreSQL configuration. The former SQLite account adapter and candidate launcher have been removed. Old SQLite `stateDir` configuration is rejected, not converted. This is the account slice of [#218](https://github.com/hpoenixf/open-etf-agent/issues/218), not a live cutover or data migration. Keep previous stores intact.

## Roles and identity

Better Auth remains pinned to 1.7.27 with its [native PostgreSQL adapter](https://better-auth.com/docs/adapters/postgresql). Configure a fixed HTTPS origin, a private auth secret file, a private file containing the PostgreSQL DSN and a fixed UUID (`storeId`) for the selected identity store. The UUID is not a user's identity or a credential. Use TLS with verification for remote TCP, or a dedicated private Unix socket. Never pass passwords or DSNs in command arguments, logs or repository files.

For qualification, use a disposable account schema `open_etf_account`. The operator pre-creates the empty schema with a dedicated migration owner. Use separate principals for migration, sign-in/sign-out and offline provisioning, with no access to `open_etf_runtime`. The test includes the exact role grants. Keep the cookie, session, logout and database-backed throttle policies unchanged. There is no public signup or account relinking.

## Prepare before serving

From a source checkout with the locked app and Better Auth sidecar installed:

```sh
node src/account-cli.mjs migrate --config /absolute/private/migrate.json
node src/account-cli.mjs provision --config /absolute/private/provision.json
node src/account-cli.mjs serve --config /absolute/private/serve.json
```

Each config is a mode-0600 JSON file. The common keys are `origin`, `secretFile`, `databaseUrlFile` and `storeId`; use the matching role's DSN file for each action. `migrate` accepts only the common keys. It prepares the schema and the store binding in one transaction and refuses nonempty or already bound schemas. It neither loads old data nor runs automatically. `provision` adds `name`, `email` and `passwordFile`. It is only an offline operator command and returns the verified opaque subject and its deterministic Project basename.

`serve` instead adds `projectRoot`, `port` and `owners`. Each owner entry has exactly `subject` and `projectId`, which the operator pins from the existing stores. Preserve the directory computed from the original account subject and the original immutable Project UUID. The Workspace runtime role and configuration come from `OPEN_ETF_AGENT_RUNTIME_STORE=postgres` and `OPEN_ETF_AGENT_RUNTIME_DATABASE_URL`, separately from authentication. No browser request can supply these settings or choose a Project path.

Before listening, the server checks the store UUID, requires already provisioned credential subjects, and verifies every pinned existing Project and its PostgreSQL registration. It does not initialize a missing Project, change its configuration or install its database schema. Without an explicit `ownerOpenAI` launch binding, this mounts only the restricted fixture Workspace, with no provider credentials or scheduler. Removing a subject from the operator pins excludes it on restart even if it has an otherwise valid session. Guest remains separate.

## Opt in to a single live Owner on an installed account host

The standard Linux archive includes the optional installer and the reviewed manifest/lock, but **does not install or start the Account adapter by default**. On the verified, freshly installed archive directory, use pinned Node 26 and explicitly run:

```sh
node dist/scripts/install-account-deps.mjs
node dist/src/account-cli.mjs serve --config /absolute/private/serve.json
```

The installer uses the exact public npm registry, a SHA-pinned dependency lock (including Better Auth 1.7.27), and no lifecycle scripts. Nothing copies the old account identity/PG state, changes package roots or services, or contacts a provider. For a source checkout the corresponding commands use `scripts/` and `src/` (without the `dist/` prefix).

For the live path pin exactly one of the already provisioned `owners` entries; add `ownerOpenAI` with exactly `environment` (`stage` or `production`), `configSha256` (the existing native Owner Project's verified SHA-256), and `liveConfigFile` (an absolute mode-0600 path to the reviewed [native Owner configuration](local-gui-live.md#direct-openai-in-the-authenticated-owner-workbench)). The private supervisor sets `FUNDLIX_OWNER_ENVIRONMENT` to the same environment and maps its existing authorized OpenAI secret to `fundlix-owner-openai-stage.key` or `fundlix-owner-openai-production.key` in that service's `CREDENTIALS_DIRECTORY`, not both. The named mode-0400 or mode-0600 regular credential file is read only after the account identity, existing PG Project and exact config match. The Web host never reads ambient OpenAI/Go values, never falls back, and listens only on loopback for the authorized same-origin HTTPS account boundary. Keep provider/DB secrets, this config and host state out of the public release and do not pass them in process arguments.

Start the [separate Worker](local-gui-live.md#direct-openai-in-the-authenticated-owner-workbench) against the same externally verified PG Project ID/config and the matching environment's OpenAI slot through the operator's managed credential delivery. The Web host does not run that Worker. Do not reuse the historical Go launcher. This is not authority to convert an existing Project or restart legacy work; a Stage rollout still needs an approved private listener, correct account/runtime roles and original history/schedule separation, real owner login and deliberate provider/tool/scheduler checks before traffic changes.

## Read-only SOFR in the authenticated Owner workspace

To enable New York Fed SOFR for one already provisioned PostgreSQL Owner,
install the locked `@fundlix/data` dependency and add `ownerData` beside
`ownerOpenAI` in the private account configuration. Set `profile` to
`fundlix-public-sofr@1`, copy the exact `environment` and `configSha256`
from `ownerOpenAI`, and set `projectId` to the pinned Owner Project UUID.
The account host rejects mismatched pins. Omitting the field keeps Data off.

An eligible interactive question can use `search_data`, `describe_data` and
`query_data`. The SDK reads only the effective date requested from the New
York Fed and reports a missing observation without substituting a nearby date.
The service allows one query per Run within the live mount. It never gives the
model a URL selector or a data credential. Offline requests, the scheduled
Worker and the separate loopback pilot do not acquire this access. To qualify
a hosted deployment, read the tool returns and original answer from that
same authenticated Project. The controlled PostgreSQL test does not establish
a live provider result.

## Qualification

In a clean Node 26 install, run the existing pinned sidecar installer (`node scripts/install-account-deps.mjs`). With an installed PostgreSQL 17+ and an owned test directory, run:

```sh
OPEN_ACCOUNT_TEST_PG_BIN=/absolute/path/to/postgres/bin \
  node --test --test-concurrency=1 \
    test/account-postgres.test.mjs test/account-site.test.mjs test/guest-site.test.mjs
```

The account qualification initializes and destroys its own loopback-only cluster with unique test passwords. It does not accept an existing database URL. The dedicated CI job does not skip PostgreSQL. The suite executes the actual canonical commands, verifies missing or wrong configuration does not open a listener, and checks distinct users, the original report after restart, durable logout and Guest isolation. The account HTTP boundary only accepts already-mounted, explicitly pinned Workspaces. Offline HTTP tests inject disposable fixture Workspaces before listening; this is not a SQLite account mode.

A real deployment still needs a separate decision and proof that identities, sessions, authorization, original Projects and private data remain intact. Do not apply these setup commands to an existing account store.

## Multiple Owner data sources

Use `fundlix-owner-sources@1` with the same three pins as the SOFR profile
to enable the live catalog. Keep the old profile for SOFR-only installations.
The authenticated Web process reads optional private files named
`fundlix-data-<slot>-<environment>.key` from its credential directory. The
accepted slots are `fred`, `sec` (an approved SEC User-Agent with contact),
`wind`, `hithink`, `alphavantage`, `twelvedata`, `alpaca-id` and `alpaca-secret`.
Both Alpaca slots are required. Missing slots hide those readers. No ambient
provider variable is consulted. Remove the slots and remount to revoke access.
Only provision feeds whose use the account holder has authorized.

The catalog includes SOFR, BLS CPI-U, USD/CAD and ECB EUR/USD without keys.
The two ECB channels describe one fixing. Research tools also support DGS10,
AAPL 10-K annual revenue and Wind unadjusted fund closes when enabled.
Each interactive Run may request up to 16 distinct research observations
during a mount. The Worker and guests receive no Data credentials.

Open **选工具 → Fundlix Data 直接查询** for a private read without a model call.
Owner-only US quotes, HiThink rolling-month NAV, disclosed holdings and
forward-adjusted ETF closes use this view. Results are excluded from the
conversation and returned with private no-store headers. Verify actual rights
for personal viewing before provisioning. Alpaca is historical IEX only.
US symbol coverage is IBM, SPY, IVV, VOO and QQQ. HiThink NAV requires the
verified RMB fund class. A missing date has no substitute. Wind and HiThink
closes have different adjustment bases. Never compare them as identical prices.

This product uses the FRED® API but is not endorsed or certified by the
Federal Reserve Bank of St. Louis.
