import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { safeDirectory } from '../storage/files.mts';

const reports = ['report.json', 'report.csv', 'report.html'] as const;
type ReportName = (typeof reports)[number];
type Directory = Readonly<{ path: string; stat: BigIntStats }>;
type ExpectedReport = Readonly<{ bytes: number; sha256: string }>;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isReportName = (value: unknown): value is ReportName =>
  reports.some((name) => name === value);
const manifestLimit = 8192;
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const sameInode = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino;
const isSingleFile = (entry: BigIntStats) => entry.isFile() && entry.nlink === 1n;
const sameVersion = (a: BigIntStats, b: BigIntStats) =>
  sameInode(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
const reject = (code: string): never => {
  throw Object.assign(new Error(code), { code });
};

async function bindDirectory(input: string): Promise<Directory> {
  const path = await safeDirectory(input);
  const stat = await lstat(path, { bigint: true });
  if (!stat.isDirectory()) reject('BUNDLE_DIRECTORY_CHANGED');
  return { path, stat };
}

async function checkDirectory(bundle: Directory): Promise<void> {
  await safeDirectory(bundle.path);
  const current = await lstat(bundle.path, { bigint: true });
  if (!current.isDirectory() || !sameInode(bundle.stat, current))
    reject('BUNDLE_DIRECTORY_CHANGED');
}

async function readBundleFile<T>(
  bundle: Directory,
  name: ReportName | 'manifest.json',
  read: (file: FileHandle, stat: BigIntStats) => Promise<T>
): Promise<T> {
  await checkDirectory(bundle);
  const path = join(bundle.path, name); // The caller supplies only fixed names.
  const entry = await lstat(path, { bigint: true });
  if (!isSingleFile(entry)) reject('BUNDLE_FILE_NOT_REGULAR');
  const file = await open(path, readFlags);
  try {
    const stat = await file.stat({ bigint: true });
    if (!isSingleFile(stat) || !sameVersion(entry, stat)) reject('BUNDLE_FILE_NOT_REGULAR');
    await checkDirectory(bundle);
    // Check the name again before reading from the validated descriptor.
    const current = await lstat(path, { bigint: true });
    if (!isSingleFile(current) || !sameVersion(stat, current)) reject('BUNDLE_FILE_CHANGED');
    const value = await read(file, stat);
    const after = await file.stat({ bigint: true });
    const named = await lstat(path, { bigint: true });
    await checkDirectory(bundle);
    if (
      !isSingleFile(after) ||
      !isSingleFile(named) ||
      !sameVersion(stat, after) ||
      !sameVersion(stat, named)
    ) {
      reject('BUNDLE_FILE_CHANGED');
    }
    return value;
  } finally {
    await file.close();
  }
}

async function readReceipt(
  bundle: Directory
): Promise<ReadonlyMap<ReportName, ExpectedReport> | null> {
  const document: unknown = await readBundleFile(bundle, 'manifest.json', async (file, stat) => {
    if (stat.size < 1n || stat.size > BigInt(manifestLimit)) return null;
    const bytes = Buffer.alloc(Number(stat.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) return null;
      offset += bytesRead;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  });
  if (
    !isRecord(document) ||
    document.schemaVersion !== 'portfolio-scenario-export@1' ||
    document.reportSchema !== 'portfolio-scenario-report@1' ||
    !Array.isArray(document.files) ||
    document.files.length !== reports.length
  ) {
    return null;
  }

  const entries = new Map<ReportName, ExpectedReport>();
  const files: readonly unknown[] = document.files;
  for (const item of files) {
    if (
      !isRecord(item) ||
      !isReportName(item.name) ||
      entries.has(item.name) ||
      typeof item.bytes !== 'number' ||
      !Number.isSafeInteger(item.bytes) ||
      item.bytes < 0 ||
      typeof item.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(item.sha256)
    ) {
      return null;
    }
    entries.set(item.name, { bytes: item.bytes, sha256: item.sha256 });
  }
  return entries;
}

async function checkReport(bundle: Directory, name: ReportName, expected: ExpectedReport) {
  try {
    return await readBundleFile(bundle, name, async (file, stat) => {
      if (stat.size !== BigInt(expected.bytes)) return 'byte count mismatch';
      const digest = createHash('sha256');
      let bytes = 0;
      for await (const chunk of file.createReadStream({ autoClose: false })) {
        bytes += chunk.length;
        if (bytes > expected.bytes) return 'byte count mismatch';
        digest.update(chunk);
      }
      if (bytes !== expected.bytes) return 'byte count mismatch';
      if (digest.digest('hex') !== expected.sha256) return 'SHA-256 mismatch';
      return 'OK';
    });
  } catch (error) {
    const code = isRecord(error) ? error.code : null;
    if (code === 'ENOENT') return 'missing';
    if (code === 'BUNDLE_FILE_NOT_REGULAR' || code === 'ELOOP') {
      return 'not a regular file in the bundle';
    }
    return 'unreadable';
  }
}

export async function verifyPortfolioExportCli(args: readonly string[]): Promise<0 | 1> {
  const [directory, ...extra] = args;
  if (!directory || extra.length) {
    console.error('Usage: node src/portfolio-ledger/verify-export-cli.mjs BUNDLE_DIR');
    return 1;
  }
  const bundle = await bindDirectory(directory).catch(() => null);
  const entries = bundle ? await readReceipt(bundle).catch(() => null) : null;
  if (!bundle || !entries) {
    console.error('manifest.json: missing, unreadable, or invalid export manifest');
    return 1;
  }
  let result: 0 | 1 = 0;
  for (const name of reports) {
    const expected = entries.get(name);
    const status = expected ? await checkReport(bundle, name, expected) : 'unreadable';
    console.log(`${name}: ${status}`);
    if (status !== 'OK') result = 1;
  }
  return result;
}
