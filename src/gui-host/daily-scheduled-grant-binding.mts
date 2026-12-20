export type ScheduledWatchRunBinding = Readonly<{
  grantId: string;
  ordinal: number;
  watchId: string;
  watchDate: string;
  scheduledAt: number;
  configRevision: string;
  route: 'owner-responses@1';
  model: string;
}>;

const fields = [
  'grantId',
  'ordinal',
  'watchId',
  'watchDate',
  'scheduledAt',
  'configRevision',
  'route',
  'model'
] as const;

export function validScheduledWatchRun(value: unknown): value is ScheduledWatchRunBinding {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== fields.length ||
    !fields.every((key) => Object.hasOwn(value, key))
  )
    return false;
  const b = value as Record<string, unknown>;
  return (
    typeof b.grantId === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(b.grantId) &&
    typeof b.ordinal === 'number' &&
    Number.isSafeInteger(b.ordinal) &&
    b.ordinal > 0 &&
    typeof b.watchId === 'string' &&
    /^w[a-f0-9]{24}$/.test(b.watchId) &&
    typeof b.watchDate === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(b.watchDate) &&
    typeof b.scheduledAt === 'number' &&
    Number.isSafeInteger(b.scheduledAt) &&
    b.scheduledAt > 0 &&
    b.scheduledAt <= 8_640_000_000_000_000 &&
    typeof b.configRevision === 'string' &&
    /^[a-f0-9]{64}$/.test(b.configRevision) &&
    b.route === 'owner-responses@1' &&
    typeof b.model === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(b.model)
  );
}
