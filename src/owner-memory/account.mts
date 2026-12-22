import { createHash } from 'node:crypto';
import { withPostgresRuntimeScope } from '../postgres/async-transaction.mts';
import { createOwnerMemoryHandler } from './http.mts';
import { createOwnerMemoryStore } from './pg.mts';

// A local lexical index for manually entered text. Never mix these features
// with a semantic encoder, or send the user's memory to a model on save.
const dimensions = 1024;
async function encode(text: string) {
  const chars = Array.from(text.normalize('NFKC').toLowerCase());
  const vector = Array<number>(dimensions).fill(0);
  for (let i = 0; i < chars.length; i++) {
    const token = chars[i] + (chars[i + 1] ?? '');
    const bin = createHash('sha256').update(token).digest().readUInt16BE() % dimensions;
    vector[bin]++;
  }
  return vector;
}

// The account router has already selected one authenticated, pinned Project.
// Use the same server-derived partition for SQL policy and record identity.
export function accountMemory(connectionString: string, trustedOrigin: string, projectId: string) {
  const scope = createHash('sha256')
    .update(JSON.stringify(['account-memory@1', projectId]))
    .digest('hex');
  const store = createOwnerMemoryStore({
    db: {
      query: (sql, values) =>
        withPostgresRuntimeScope(connectionString, { scope }, (tx) => tx.query(sql, values))
    },
    dimensions,
    embeddingSpace: 'account-char-bigram@1',
    embed: encode
  });
  return createOwnerMemoryHandler({
    trustedOrigin,
    store,
    resolveSession: () => ({ role: 'owner', workspaceId: scope })
  });
}
