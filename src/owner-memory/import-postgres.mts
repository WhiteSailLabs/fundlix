import type { Pool } from 'pg';
import { createOwnerMemoryStore } from './pg.mts';
import type { ImportHost } from './import.mts';

// The existing Owner store owns every write and revision. Use a local encoder only.
export function postgresMemoryImport({
  pool,
  chooseTool,
  localEmbed,
  dimensions,
  embeddingSpace
}: {
  pool: Pool;
  chooseTool: ImportHost['chooseTool'];
  localEmbed: (body: string, kind: 'document' | 'query') => Promise<unknown>;
  dimensions: number;
  embeddingSpace: string;
}): ImportHost {
  return {
    chooseTool,
    async withStore(workspace, work) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout='3s'");
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
          'owner-import:' + workspace
        ]);
        const store = createOwnerMemoryStore({
          db: client,
          embed: localEmbed,
          dimensions,
          embeddingSpace
        });
        const value = await work({
          list: store.list,
          remove: store.remove,
          async create(...args) {
            await client.query('SAVEPOINT import_item');
            try {
              const row = await store.create(...args);
              await client.query('RELEASE SAVEPOINT import_item');
              return row;
            } catch (e) {
              await client.query('ROLLBACK TO SAVEPOINT import_item');
              await client.query('RELEASE SAVEPOINT import_item');
              throw e;
            }
          }
        });
        await client.query('COMMIT');
        return value;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }
  };
}
