import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { access, lstat, open, realpath } from 'node:fs/promises';
import { request, type IncomingMessage } from 'node:http';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface DoctorOptions {
  root?: string;
  mode?: 'offline' | 'live';
  projectDir?: string;
  liveConfig?: string;
  port?: number;
  expectedVersion?: string;
  expectedNode?: string;
  target?: 'cli' | 'workspace';
  /** Observed runtime, injectable for offline diagnostics. */
  nodeVersion?: string;
}
type Status = 'ok' | 'info' | 'error' | 'skipped';
type Check<S extends Status, C extends string> = { status: S; code: C; next: string };
function check<S extends Status, C extends string>(status: S, code: C, next: string): Check<S, C>;
function check<S extends Status, C extends string, D extends object>(
  status: S,
  code: C,
  next: string,
  details: D
): Check<S, C> & D;
function check(status: Status, code: string, next: string, details: object = {}) {
  return { status, code, next, ...details };
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const errorCode = (error: unknown) => (isRecord(error) ? error.code : undefined);

interface PackageMetadata {
  version: string;
  engines?: unknown;
  dependencies?: unknown;
}
export const versionPattern = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const packageName = /^(?:@[a-z0-9_-]+\/)?[a-z0-9][a-z0-9._-]*$/;
const moduleRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const decoder = new TextDecoder('utf8', { fatal: true });

async function readBounded(path: string, limit: number): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error('CONFIG_FILE_UNSAFE');
    const buffer = Buffer.alloc(limit + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > limit) throw new Error('CONFIG_FILE_UNSAFE');
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

const readJson = async (path: string, limit: number): Promise<unknown> =>
  JSON.parse(decoder.decode(await readBounded(path, limit)));

function launchLayout(manifest: Record<string, unknown>) {
  const { scripts } = manifest;
  if (!isRecord(scripts) || scripts.gui !== scripts.workspace) return undefined;
  if (scripts.workspace === 'node src/gui-cli.mjs') return 'source';
  if (scripts.workspace === 'node dist/src/gui-cli.mjs') return 'archive';
}

async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
}

async function defaultInstallRoot() {
  if (basename(moduleRoot) !== 'dist') return moduleRoot;
  const parent = dirname(moduleRoot);
  // The module lives under dist/src in an archive. A source checkout whose
  // directory happens to be named dist still uses its own source manifest.
  try {
    if (await exists(join(parent, 'release.receipt'))) return parent;
    const manifest = await readJson(join(parent, 'package.json'), 65536);
    if (isRecord(manifest) && launchLayout(manifest) === 'archive') return parent;
  } catch {
    // The normal installation check will report an incomplete layout. Do not
    // search any further ancestors or execute a launcher to discover a root.
  }
  return moduleRoot;
}

async function regularLaunchFile(root: string, directories: string[]) {
  let path = root;
  // lstat each path below the root. The operator's root may be a managed release
  // pointer, but a launcher or subdirectory inside the bundle may not be a link.
  for (const dir of directories) {
    path = join(path, dir);
    if (!(await lstat(path)).isDirectory()) return false;
  }
  return (await lstat(join(path, 'gui-cli.mjs'))).isFile();
}

async function archiveMatches(root: string, version: string, lock: Buffer) {
  if ((await exists(join(root, 'src'))) || !(await regularLaunchFile(root, ['dist', 'src'])))
    return false;
  const receipt = decoder.decode(await readBounded(join(root, 'release.receipt'), 1024));
  const fields =
    /^version=([^\n]+)\ncommit=([a-f0-9]{40})\ntree=([a-f0-9]{40})\nnode=([^\n]+)\nnpm=([^\n]+)\nplatform=linux\/x64\nlock_sha256=([a-f0-9]{64})\n$/.exec(
      receipt
    );
  // This ties the archive layout to its local build receipt and exact lock
  // bytes; it does not authenticate those bytes or replace SHA256SUMS checks.
  return (
    fields !== null &&
    fields[0] === receipt &&
    fields[1] === version &&
    !/^0+$/.test(fields[2]) &&
    !/^0+$/.test(fields[3]) &&
    versionPattern.test(fields[4]) &&
    versionPattern.test(fields[5]) &&
    fields[6] === createHash('sha256').update(lock).digest('hex')
  );
}

async function installation(root: string) {
  const incomplete = check(
    'error',
    'INSTALLATION_INCOMPLETE',
    'Use the intended release checkout or reinstall the verified Linux archive.'
  );
  let pkg: PackageMetadata;
  let packages: Record<string, unknown>;
  try {
    const [manifest, lockBytes] = await Promise.all([
      readJson(join(root, 'package.json'), 65536),
      readBounded(join(root, 'package-lock.json'), 2 * 1024 * 1024)
    ]);
    const lock: unknown = JSON.parse(decoder.decode(lockBytes));
    if (
      !isRecord(manifest) ||
      manifest.name !== 'open-etf-agent' ||
      typeof manifest.version !== 'string' ||
      !versionPattern.test(manifest.version) ||
      !isRecord(lock) ||
      lock.lockfileVersion !== 3 ||
      !isRecord(lock.packages) ||
      !isRecord(lock.packages['']) ||
      lock.packages[''].name !== manifest.name ||
      lock.packages[''].version !== manifest.version
    )
      return { result: incomplete };
    const layout = launchLayout(manifest);
    if (
      (layout === 'source' && !(await regularLaunchFile(root, ['src']))) ||
      (layout === 'archive' && !(await archiveMatches(root, manifest.version, lockBytes))) ||
      layout === undefined
    )
      return { result: incomplete };
    pkg = {
      version: manifest.version,
      engines: manifest.engines,
      dependencies: manifest.dependencies
    };
    packages = lock.packages;
  } catch {
    return { result: incomplete };
  }
  const names = Object.keys(pkg.dependencies ?? {});
  const dependencies = await Promise.all(
    names.map(async (name) => {
      if (!packageName.test(name)) return false;
      try {
        const dependency = await readJson(join(root, 'node_modules', name, 'package.json'), 262144);
        const locked = packages['node_modules/' + name];
        return (
          isRecord(dependency) &&
          dependency.version === (isRecord(locked) ? locked.version : undefined) &&
          dependency.name === name
        );
      } catch {
        return false;
      }
    })
  );
  const missingDependencies = dependencies.filter((value) => !value).length;
  const result = missingDependencies
    ? check(
        'error',
        'DEPENDENCIES_INCOMPLETE',
        'Run npm ci --ignore-scripts from the intended release checkout.',
        { missingDependencies }
      )
    : check('ok', 'READY', 'The release manifest, lock and direct dependencies are present.');
  return { pkg, result };
}

function runtime(
  pkg: PackageMetadata | undefined,
  { expectedVersion, expectedNode, target, nodeVersion }: DoctorOptions
) {
  const node = nodeVersion ?? process.versions.node;
  const app = pkg?.version ?? null;
  const engine = isRecord(pkg?.engines) ? pkg.engines.node : undefined;
  const clauses = typeof engine === 'string' && engine.length <= 128 ? engine.split(' || ') : [];
  const ranges = clauses
    .map((clause) => /^>=(\d{1,4}\.\d{1,4}\.\d{1,4}) <(\d{1,4})$/.exec(clause))
    .filter(
      (range): range is RegExpExecArray =>
        range !== null && Number(range[1].split('.')[0]) < Number(range[2])
    );
  // Only the Node 26 lane of the published engine range supports Workspace.
  const validManifest = ranges.length > 0 && ranges.length === clauses.length;
  const eligible =
    target === 'workspace'
      ? ranges.filter((range) => range[1].startsWith('26.') && range[2] === '27')
      : ranges;
  const supportedRange =
    validManifest && eligible.length ? eligible.map((range) => range[0]).join(' || ') : null;
  const details = {
    node,
    app,
    expectedNode: expectedNode ?? null,
    expectedVersion: expectedVersion ?? null,
    supportedRange
  };
  if (
    (expectedVersion && app && expectedVersion !== app) ||
    (expectedNode && expectedNode !== node)
  ) {
    return check(
      'error',
      'VERSION_MISMATCH',
      'Use the requested release checkout and the same Node executable as the service launcher.',
      details
    );
  }
  if (target && !versionPattern.test(node))
    return check(
      'skipped',
      'RUNTIME_UNKNOWN',
      'Check the Node version used by the launcher.',
      details
    );
  if (!supportedRange)
    return check(
      'skipped',
      'ENGINE_RANGE_UNAVAILABLE',
      'Verify the installation manifest before checking its Node range.',
      details
    );
  const numeric = (version: string) =>
    version.split('.').reduce((value, part) => value * 10000 + Number(part), 0);
  if (
    !versionPattern.test(node) ||
    !eligible.some(
      (range) => numeric(node) >= numeric(range[1]) && Number(node.split('.')[0]) < Number(range[2])
    )
  ) {
    return check(
      'error',
      'NODE_UNSUPPORTED',
      'Switch the launch environment to a supported Node version.',
      details
    );
  }
  return check(
    'ok',
    'SUPPORTED',
    target === 'cli'
      ? 'The runtime supports the offline CLI. Workspace readiness was not checked.'
      : target === 'workspace'
        ? 'The runtime meets the Workspace Node requirement. Check deployment and service health separately.'
        : 'The current Node and selected release match these checks.',
    details
  );
}

async function permissions(projectDir?: string) {
  if (!projectDir)
    return check(
      'skipped',
      'PROJECT_NOT_SELECTED',
      'Pass --project DIR to check your service data directory.'
    );
  let candidate = resolve(projectDir),
    isProject = true;
  for (;;) {
    try {
      const stat = await lstat(candidate);
      if (!stat.isDirectory() || (await realpath(candidate)) !== candidate) {
        return check(
          'error',
          'DIRECTORY_UNSAFE',
          'Select an ordinary project directory and avoid symlink ancestors.'
        );
      }
      await access(candidate, constants.R_OK | constants.W_OK | constants.X_OK);
      return isProject
        ? check('ok', 'ACCESSIBLE', 'This account has read, write and search access.')
        : check(
            'info',
            'PROJECT_DIRECTORY_MISSING',
            'The nearest existing parent is accessible for a first launch.'
          );
    } catch (error) {
      if (errorCode(error) !== 'ENOENT' || candidate === dirname(candidate)) {
        return check(
          'error',
          'DIRECTORY_INACCESSIBLE',
          'Check directory ownership and read, write and search access for the launch account.'
        );
      }
      candidate = dirname(candidate);
      isProject = false;
    }
  }
}

async function configuration(
  { mode, liveConfig, projectDir }: Pick<DoctorOptions, 'mode' | 'liveConfig' | 'projectDir'>,
  install: Awaited<ReturnType<typeof installation>>['result']
) {
  if (mode === 'live') {
    if (!liveConfig)
      return check(
        'error',
        'LIVE_CONFIG_REQUIRED',
        'Pass the existing live launch config with --live-config FILE.'
      );
    try {
      const config = await readJson(resolve(liveConfig), 16384);
      if (install.status !== 'ok')
        return check(
          'skipped',
          'LIVE_VALIDATOR_UNAVAILABLE',
          'Complete the installation, then retry live config validation.'
        );
      const { prepareGuiLiveConfig } = await import('../gui-host/live-config.mts');
      prepareGuiLiveConfig(config, process.env);
    } catch (error) {
      if (errorCode(error) === 'ENOENT')
        return check(
          'error',
          'LIVE_CONFIG_REQUIRED',
          'Check that the selected live configuration file exists.'
        );
      if (errorCode(error) === 'GUI_LIVE_API_KEY_ENV_REQUIRED')
        return check(
          'error',
          'LIVE_ENV_REQUIRED',
          'Supply ETF_GUI_PROVIDER_KEY through the existing launch environment.'
        );
      return check(
        'error',
        'LIVE_CONFIG_INVALID',
        'Review the selected config against the existing live launch guide.'
      );
    }
  }
  if (!projectDir)
    return mode === 'live'
      ? check(
          'ok',
          'LIVE_CONFIG_VALID',
          'The live launch settings are valid. Pass --project DIR to check project initialization.'
        )
      : check(
          'skipped',
          'PROJECT_NOT_SELECTED',
          'Pass --project DIR to check whether project configuration exists.'
        );
  try {
    const file = await lstat(join(resolve(projectDir), 'project.json'));
    if (!file.isFile())
      return check(
        'error',
        'PROJECT_CONFIG_UNSAFE',
        'Use the project configuration created by the normal launcher.'
      );
    await access(join(resolve(projectDir), 'project.json'), constants.R_OK);
    return check(
      'ok',
      'CONFIG_PRESENT',
      'The project config is readable. Check the launch logs if initialization still fails.'
    );
  } catch (error) {
    if (errorCode(error) === 'ENOENT')
      return check(
        'info',
        'PROJECT_NOT_INITIALIZED',
        'Run the normal launcher when you are ready to initialize this project.'
      );
    return check(
      'error',
      'PROJECT_CONFIG_INACCESSIBLE',
      'Check the project config permissions for the launch account.'
    );
  }
}

async function health(port?: number) {
  if (port === undefined)
    return check(
      'skipped',
      'PROBE_NOT_REQUESTED',
      'Pass --port N to check an existing local GUI listener.'
    );
  try {
    const { statusCode, headers } = await new Promise<
      Pick<IncomingMessage, 'statusCode' | 'headers'>
    >((done, fail) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/',
          method: 'HEAD',
          agent: false,
          signal: AbortSignal.timeout(1500)
        },
        (res) => {
          done({ statusCode: res.statusCode, headers: res.headers });
          res.destroy();
        }
      );
      req.once('error', fail);
      req.end();
    });
    const gui =
      statusCode === 200 &&
      headers['content-type']?.startsWith('text/html') &&
      headers['referrer-policy'] === 'no-referrer' &&
      headers['cross-origin-resource-policy'] === 'same-origin';
    if (gui)
      return check(
        'ok',
        'HTTP_RESPONDING',
        'The local GUI homepage responded. Check service logs for deeper readiness.',
        { httpStatus: statusCode, serviceVersion: null }
      );
    return check(
      'error',
      'UNEXPECTED_HTTP_RESPONSE',
      'Confirm this is the direct local GUI port. Redirects are not followed.',
      { httpStatus: statusCode, serviceVersion: null }
    );
  } catch {
    return check(
      'error',
      'SERVICE_UNREACHABLE',
      'Check whether the service is running and listening on the selected loopback port.'
    );
  }
}

export async function diagnoseDeployment({
  root,
  mode = 'offline',
  projectDir,
  liveConfig,
  port,
  expectedVersion,
  expectedNode,
  target,
  nodeVersion
}: DoctorOptions = {}) {
  const { pkg, result } = await installation(
    root === undefined ? await defaultInstallRoot() : resolve(root)
  );
  const [config, dirs, service] = await Promise.all([
    configuration({ mode, liveConfig, projectDir }, result),
    permissions(projectDir),
    health(port)
  ]);
  const checks = {
    installation: result,
    runtime: runtime(pkg, { expectedVersion, expectedNode, target, nodeVersion }),
    configuration: config,
    permissions: dirs,
    health: service
  };
  return {
    schemaVersion: 'deploy-doctor@1' as const,
    ...(target && { target }),
    mode,
    ok: Object.values(checks).every((item) => item.status !== 'error'),
    checks
  };
}

export type DoctorReport = Awaited<ReturnType<typeof diagnoseDeployment>>;
