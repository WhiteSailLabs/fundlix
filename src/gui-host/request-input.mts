import type { IncomingMessage } from 'node:http';

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}
// RequestError messages are private to the host except for this startup refusal.
export function disabledWorkerReason(error: unknown) {
  return error instanceof RequestError &&
    error.status === 400 &&
    error.message === 'SCHEDULED_WORKER_NOT_CONFIGURED'
    ? 'SCHEDULED_WORKER_NOT_CONFIGURED'
    : null;
}
export function reject(status: number, code: string): never {
  throw new RequestError(status, code);
}
export function exact(input: unknown, keys: readonly string[]): input is Record<string, unknown> {
  return (
    input !== null &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    Object.keys(input).sort().join() === [...keys].sort().join()
  );
}
export async function readBody(req: IncomingMessage, limit: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) reject(413, 'INPUT_TOO_LARGE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export async function inputFor(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  if (req.headers['content-type']?.split(';', 1)[0].trim() !== 'application/json')
    reject(415, 'JSON_REQUIRED');
  const bytes = await readBody(req, 18432);
  try {
    const input: unknown = JSON.parse(bytes.toString('utf8'));
    return input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : null;
  } catch {
    reject(400, 'INVALID_JSON');
  }
}
