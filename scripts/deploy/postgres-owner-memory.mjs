// Render the existing memory schema into the restricted account runtime.
import { ownerMemorySchema } from '../../src/owner-memory/pg.mts';
import { memoryTables } from '../../src/postgres/schema.mts';

export const migration = String.raw`\set ON_ERROR_STOP on
BEGIN;
DO $migration$
BEGIN
  IF (SELECT count(*) FROM open_etf_runtime.schema_version) <> 1 OR
     (SELECT min(version) FROM open_etf_runtime.schema_version) <> 1 THEN
    RAISE EXCEPTION 'Unsupported runtime schema';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector'
            AND extnamespace <> 'open_etf_runtime'::regnamespace) THEN
    RAISE EXCEPTION 'Account memory requires pgvector in open_etf_runtime. Existing extension left untouched.';
  END IF;
END;
$migration$;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA open_etf_runtime;
SET LOCAL search_path = open_etf_runtime;
${ownerMemorySchema}
${memoryTables
  .map(
    (table) => `
ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_scope ON ${table};
CREATE POLICY owner_scope ON ${table}
 USING (workspace_id = open_etf_runtime.scope_key())
 WITH CHECK (workspace_id = open_etf_runtime.scope_key());
REVOKE ALL ON ${table} FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON ${table} TO :"runtime_role";`
  )
  .join('\n')}
COMMIT;
`;
if (import.meta.main) process.stdout.write(migration);
