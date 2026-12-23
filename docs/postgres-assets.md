# PostgreSQL release assets and offline plans

Run `node scripts/postgres-assets.mjs PROFILE` in the source checkout. It prints
ordered SQL filenames, one per line. It neither contacts PostgreSQL nor decides
what is installed. The release build packages all listed assets. The
`postgres-owner-memory.mjs` source **renders** `postgres-owner-memory.sql`; the
other inputs are copied unchanged.

- **preview**: the Compose quickstart initializes only the base runtime on a new
  volume. Do not turn this into a full installation. The tagged preview kit
  stays self-contained and does not need Node inside the PostgreSQL container.
- **runtime-qualification**: the isolated PG fixture installs the base, tests
  the missing Daily schema when applicable, then installs the listed addons in
  order. Daily scheduled grants reference Daily Watch and must come after it.
  Artifact-only and restore modes keep their separate existing paths.
- **account-memory-qualification**: the pgvector fixture reads its SQL from the
  built package, with owner memory last. Research delivery and Jaeger receipts
  remain capability-specific assets. Packaging them does not activate them.

## Reading a released package without the source checkout

Open `dist/scripts/deploy/postgres-assets.json` in the extracted release. In
`fundlix-postgres-assets@1`, rows are in dependency order. Each row names the
SQL file **next to this manifest**, its upstream asset IDs, the profiles that
use it, and SHA-256 of the exact packaged SQL bytes. For owner memory the
digest covers the rendered SQL, not the generator. An empty `profiles` list
means the asset is shipped for a capability-specific setup, not selected
by preview or either qualification profile.

From the release root, list just the preview plan without running SQL:

```sh
node -e "const p=require('./dist/scripts/deploy/postgres-assets.json'); console.log(p.assets.filter(a=>a.profiles.includes('preview')).map(a=>a.file).join('\n'))"
```

This lists `postgres-runtime.sql` only. A matching digest identifies file
bytes; it is not an execution receipt, a check of live tables or grants, or
proof that a migration is safe on an existing database.

This manifest is an asset inventory, **not an upgrade/replay runner**. Do not
pipe all emitted paths into psql against an existing database. The runtime
role remains unprivileged; the migration owner applies SQL separately.

## Remaining database acceptance for #692

Use disposable PostgreSQL databases only. First install the selected profile
into an empty database and verify tables, restricted runtime grants and no
application DDL. On an old-schema fixture with data, check schema baselining
before recording anything, then upgrade and check the original rows. Run two
upgraders concurrently: expect one apply and one verified no-op. Change a
previously applied migration in the fixture: expect rejection without data or
receipt mutation. Inject a mid-migration SQL failure: expect rollback and no
success marker, then retry with the unmodified release. The manifest alone
does not implement, or prove, any of these upgrade guarantees.
