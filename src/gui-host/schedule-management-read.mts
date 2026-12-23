import type { IncomingMessage } from 'node:http';
import { scheduleManagementView } from '../schedule/management-view.mts';
import type { openPostgresDailyWatch } from './daily-postgres.mts';
import { dailySlot, DAILY_TIME_ZONE, type ReadOptions } from './daily-watch.mts';

type Store = Awaited<ReturnType<typeof openPostgresDailyWatch>>;
type Ports = Readonly<{
  accountDaily:
    (Pick<Store, 'list' | 'workerActive'> & { digest: Pick<Store['digest'], 'describe'> }) | null;
  versions: Required<Pick<ReadOptions, 'emailVersion' | 'configVersion' | 'digestVersion'>>;
  digestAvailable: boolean;
  scheduleManagement?: {
    handle(request: Request): Response | null | undefined | Promise<Response | null | undefined>;
  };
  available(req: IncomingMessage): Promise<boolean>;
  reject(status: number, code: string): never;
}>;

// The workspace checks the origin and optional timeline scope before dispatch.
export async function readScheduleManagement(
  req: IncomingMessage,
  target: string,
  origin: string,
  ports: Ports
) {
  const { accountDaily, scheduleManagement, versions, reject } = ports;
  if (accountDaily) {
    if (req.method !== 'GET') reject(405, 'METHOD_NOT_ALLOWED');
    const items = await accountDaily.list(versions);
    const digest = await accountDaily.digest.describe(versions.digestVersion);
    const view = scheduleManagementView({
      once: { items: [] },
      watch: {
        items: items.filter((item) => !item.onceOn),
        autorun: await accountDaily.workerActive(),
        timeZone: DAILY_TIME_ZONE,
        digest: { ...digest, available: ports.digestAvailable }
      }
    });
    const today = dailySlot(Date.now(), '00:00').date;
    for (const item of items) {
      if (!item.onceOn) continue;
      const last = item.history[0];
      view.items.push({
        kind: 'once',
        id: item.id,
        timeZone: item.timeZone,
        scheduledAt: item.onceOn + ' ' + item.localTime,
        state:
          last?.status ??
          (!item.enabled
            ? 'cancelled'
            : item.requiresReview
              ? 'needs-review'
              : item.onceOn < today
                ? 'missed'
                : 'confirmed'),
        email: 'not-configured',
        capabilities: { cancel: item.enabled && !last && item.onceOn >= today }
      });
    }
    return { status: 200, body: view, type: undefined };
  }
  if (!scheduleManagement || !(await ports.available(req))) return reject(404, 'NOT_FOUND');
  if (req.method !== 'GET') reject(405, 'METHOD_NOT_ALLOWED');
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    for (const part of Array.isArray(value) ? value : [value]) {
      if (part !== undefined) headers.append(name, part);
    }
  }
  const result = await scheduleManagement.handle(new Request(new URL(target, origin), { headers }));
  if (!result) return reject(404, 'NOT_FOUND');
  return {
    status: result.status,
    body: Buffer.from(await result.arrayBuffer()),
    type: result.headers.get('content-type') ?? 'application/json; charset=utf-8'
  };
}
