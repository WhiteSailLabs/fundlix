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
