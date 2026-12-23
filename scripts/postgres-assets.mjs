// Packaging is not installation: a profile names only the SQL its existing fixture installs.
// Never connect to a database or infer capabilities from files discovered on disk.
const qualify = 'runtime-qualification';
const memory = 'account-memory-qualification';
const preview = 'preview';
const base = 'runtime';
const rows = [
  [base, [], [preview, qualify, memory]],
  ['research-delivery', [base], []],
  ['daily-watch', [base], [qualify, memory]],
  ['daily-scheduled-grant', ['daily-watch'], [qualify]],
  ['jaeger-receipts', [base], []],
  ['research-follow-ups', [base], [qualify, memory]],
  ['request-usage', [base], [qualify, memory]],
  ['answer-feedback', [base], [qualify, memory]],
  ['household', [base], [qualify, memory]],
  ['owner-memory', [base], [memory], 'mjs']
];
export const postgresAssets = rows.map(([id, requires, profiles, extension = 'sql']) => ({
  id, requires, profiles, source: `postgres-${id}.${extension}`, output: `postgres-${id}.sql`
}));

export function postgresPlan(profile) {
  if (![preview, qualify, memory].includes(profile)) throw new Error('Unknown PostgreSQL profile');
  return postgresAssets.filter(asset => asset.profiles.includes(profile));
}

if (import.meta.main) {
  const [profile, option, ...extra] = process.argv.slice(2);
  if (extra.length || (option !== undefined && option !== '--addons')) throw new Error('Expected PROFILE [--addons]');
  for (const asset of postgresPlan(profile)) {
    if (option !== '--addons' || asset.id !== base) console.log(asset.output);
  }
}
