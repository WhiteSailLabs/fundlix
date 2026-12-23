import { createHash } from 'node:crypto';
import { copyFile, lstat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { postgresAssets } from './postgres-assets.mjs';
import { migration as memoryMigration } from './deploy/postgres-owner-memory.mjs';

// Only the release build creates the checked destination directory. These are
// package bytes, not an inventory of installed tables or applied migrations.
export async function packagePostgresAssets(directory) {
  async function target(file) {
    const path = join(directory, file);
    try {
      if ((await lstat(path)).isSymbolicLink()) throw new Error('Refuse symlink migration target');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    return path;
  }
  const assets = [];
  for (const { id, source, output, requires, profiles } of postgresAssets) {
    const input = new URL('./deploy/' + source, import.meta.url);
    if (!(await lstat(input)).isFile())
      throw new Error('Build accepts an ordinary PostgreSQL migration only');
    const path = await target(output);
    if (id === 'owner-memory') await writeFile(path, memoryMigration);
    else await copyFile(input, path);
    assets.push({
      id,
      file: output,
      requires,
      profiles,
      sha256: createHash('sha256')
        .update(await readFile(path))
        .digest('hex')
    });
  }
  await writeFile(
    await target('postgres-assets.json'),
    JSON.stringify(
      {
        schemaVersion: 'fundlix-postgres-assets@1',
        assets
      },
      null,
      2
    ) + '\n'
  );
}
