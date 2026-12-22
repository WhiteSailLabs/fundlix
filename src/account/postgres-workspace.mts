import { accountSearchCredentials } from './search-credentials.mts';
import { createFamilyReview } from '../household/family-review.mts';
import { isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createLocalGuiWorkspace } from '../gui-host/server.mts';
import { parseGuiLiveProjectConfig } from '../gui-host/live-config.mts';
import { OWNER_OPENAI_PRIMARY_PROFILE } from '../providers/openai-responses.mts';
import { configuredProjectPostgresUrl } from '../research-project/persistence.mts';
import { inspectResearchProject } from '../research-project/project.mts';
import { safeDirectory } from '../storage/files.mts';
import { fail, privateRead } from './auth-engine.mts';
import { productionAccountWatchMail } from './watch-mail.mts';
import { slots, SOURCES_PROFILE } from '../data/owner-sources.mjs';
import { ownerDataAuthority } from '../data/owner-readonly.mjs';
import { openPostgresBetterAuth, type PostgresAccountDatabaseOptions } from './postgres.mts';
import {
  accountProjectBasename,
  canonicalAccountOrigin,
  MAX_ACCOUNT_WORKSPACES,
  startAccountSite,
  type AccountWorkspace
} from './site.mts';

type Owner = Readonly<{ subject: string; projectId: string }>;
type LiveOwner = Readonly<{
  environment: 'stage' | 'production';
  configSha256: string;
  liveConfigFile: string;
}>;
type OwnerData = Readonly<{
  profile: 'fundlix-public-sofr@1' | 'fundlix-owner-sources@1';
  environment: 'stage' | 'production';
  projectId: string;
  configSha256: string;
}>;
interface PostgresAccountSiteOptions extends PostgresAccountDatabaseOptions {
  readonly projectRoot: string;
  readonly port: number;
  readonly owners: readonly Owner[];
  readonly ownerOpenAI?: LiveOwner;
  readonly ownerData?: OwnerData;
}
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function parse(value: unknown): PostgresAccountSiteOptions {
  if (
    !isObject(value) ||
    Object.keys(value).sort().join(',') !==
      [
        'databaseUrlFile',
        'origin',
        'owners',
        'port',
        'projectRoot',
        'secretFile',
        'storeId',
        ...(Object.hasOwn(value, 'ownerOpenAI') ? ['ownerOpenAI'] : []),
        ...(Object.hasOwn(value, 'ownerData') ? ['ownerData'] : [])
      ]
        .sort()
        .join(',') ||
    typeof value.origin !== 'string' ||
    typeof value.projectRoot !== 'string' ||
    typeof value.secretFile !== 'string' ||
    typeof value.databaseUrlFile !== 'string' ||
    typeof value.storeId !== 'string' ||
    !uuid.test(value.storeId) ||
    typeof value.port !== 'number' ||
    !Number.isInteger(value.port) ||
    value.port < 0 ||
    value.port > 65535 ||
    !Array.isArray(value.owners) ||
    value.owners.length < 1 ||
    value.owners.length > MAX_ACCOUNT_WORKSPACES
  )
    fail('ACCOUNT_PG_SITE_CONFIG');
  let ownerOpenAI: LiveOwner | undefined;
  if (Object.hasOwn(value, 'ownerOpenAI')) {
    const route = value.ownerOpenAI;
    if (
      value.owners.length !== 1 ||
      !isObject(route) ||
      Object.keys(route).sort().join(',') !== 'configSha256,environment,liveConfigFile' ||
      (route.environment !== 'stage' && route.environment !== 'production') ||
      typeof route.liveConfigFile !== 'string' ||
      !isAbsolute(route.liveConfigFile) ||
      typeof route.configSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(route.configSha256)
    )
      fail('ACCOUNT_OWNER_OPENAI_CONFIG');
    ownerOpenAI = {
      environment: route.environment,
      configSha256: route.configSha256,
      liveConfigFile: route.liveConfigFile
    };
  }
  let ownerData: OwnerData | undefined;
  if (Object.hasOwn(value, 'ownerData')) {
    const data = value.ownerData;
    if (
      value.owners.length !== 1 ||
      !ownerOpenAI ||
      !isObject(data) ||
      Object.keys(data).sort().join(',') !== 'configSha256,environment,profile,projectId' ||
      (data.profile !== 'fundlix-public-sofr@1' && data.profile !== SOURCES_PROFILE) ||
      (data.environment !== 'stage' && data.environment !== 'production') ||
      data.environment !== ownerOpenAI.environment ||
      typeof data.projectId !== 'string' ||
      !uuid.test(data.projectId) ||
      typeof data.configSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(data.configSha256) ||
      data.projectId !== value.owners[0]?.projectId ||
      data.configSha256 !== ownerOpenAI.configSha256
    )
      fail('ACCOUNT_OWNER_DATA_CONFIG');
    ownerData = {
      profile: data.profile,
      environment: data.environment,
      projectId: data.projectId,
      configSha256: data.configSha256
    };
  }
  const owners: Owner[] = [];
  const subjects = new Set<string>(),
    ids = new Set<string>();
  for (const owner of value.owners) {
    if (
      !isObject(owner) ||
      Object.keys(owner).sort().join(',') !== 'projectId,subject' ||
      typeof owner.subject !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(owner.subject) ||
      typeof owner.projectId !== 'string' ||
      !uuid.test(owner.projectId) ||
      subjects.has(owner.subject) ||
      ids.has(owner.projectId)
    )
      fail('ACCOUNT_PG_SITE_CONFIG');
    subjects.add(owner.subject);
    ids.add(owner.projectId);
    owners.push({ subject: owner.subject, projectId: owner.projectId });
  }
  return {
    origin: value.origin,
    projectRoot: value.projectRoot,
    secretFile: value.secretFile,
    databaseUrlFile: value.databaseUrlFile,
    storeId: value.storeId,
    port: value.port,
    owners,
    ...(ownerOpenAI ? { ownerOpenAI } : {}),
    ...(ownerData ? { ownerData } : {})
  };
}

export async function readPostgresAccountSiteConfig(
  path: string
): Promise<PostgresAccountSiteOptions> {
  let value: unknown;
  try {
    value = JSON.parse(await privateRead(path, 8192));
  } catch {
    fail('ACCOUNT_PG_SITE_CONFIG');
  }
  return parse(value);
}

async function existingOwnerOpenAIMount(
  route: LiveOwner,
  projectDir: string,
  projectId: string,
  dataRoute?: OwnerData
) {
  const current = await inspectResearchProject({
    projectDir,
    expectedPostgresProjectId: projectId
  });
  if (
    current.configSha256 !== route.configSha256 ||
    current.config.openAIResponsesProfile !== OWNER_OPENAI_PRIMARY_PROFILE
  )
    fail('ACCOUNT_OWNER_OPENAI_PROJECT');
  let liveConfig: unknown;
  try {
    liveConfig = JSON.parse(await privateRead(route.liveConfigFile, 8192));
    if (!isDeepStrictEqual(parseGuiLiveProjectConfig(liveConfig), current.config))
      fail('ACCOUNT_OWNER_OPENAI_PROJECT');
  } catch {
    fail('ACCOUNT_OWNER_OPENAI_PROJECT');
  }
  // Never read the process's ambient OpenAI/Go keys. Only this exact systemd
  // delivery slot is admitted, after auth subject/Project/config verification.
  let key: string;
  let credentialsDirectory: string;
  try {
    const directory = process.env.CREDENTIALS_DIRECTORY;
    if (typeof directory !== 'string' || !isAbsolute(directory))
      fail('ACCOUNT_OWNER_OPENAI_CREDENTIAL');
    credentialsDirectory = await safeDirectory(directory);
    const path = join(credentialsDirectory, 'fundlix-owner-openai-' + route.environment + '.key');
    key = (await privateRead(path, 4096)).replace(/\r?\n$/, '');
    if (!key || key !== key.trim() || /[\r\n\0]/.test(key)) fail('ACCOUNT_OWNER_OPENAI_CREDENTIAL');
  } catch {
    fail('ACCOUNT_OWNER_OPENAI_CREDENTIAL');
  }
  if (
    dataRoute &&
    (dataRoute.projectId !== projectId ||
      dataRoute.configSha256 !== current.configSha256 ||
      dataRoute.environment !== route.environment)
  )
    fail('ACCOUNT_OWNER_DATA_PROJECT');
  const keys: Record<string, string> = {};
  if (dataRoute?.profile === SOURCES_PROFILE) {
    const directory = await safeDirectory(process.env.CREDENTIALS_DIRECTORY!);
    for (const slot of slots) {
      try {
        const value = (
          await privateRead(
            join(directory, 'fundlix-data-' + slot + '-' + route.environment + '.key'),
            1024
          )
        ).replace(/\r?\n$/, '');
        if (!value || value.trim() !== value || !/^[ -~]+$/.test(value))
          fail('ACCOUNT_OWNER_DATA_CREDENTIAL');
        keys[slot] = value;
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT')
          fail('ACCOUNT_OWNER_DATA_CREDENTIAL');
      }
    }
  }
  return {
    liveConfig,
    env: Object.freeze({
      ETF_OPENAI_API_KEY: key,
      ...(await accountSearchCredentials(
        credentialsDirectory,
        route.environment,
        current.config.ownerConnectivity
      ))
    }),
    ...(dataRoute
      ? {
          ownerDataAuthority: ownerDataAuthority({
            projectId,
            configSha256: current.configSha256,
            profile: dataRoute.profile,
            keys
          })
        }
      : {})
  };
}

// The existing subject slug is still the only path. An operator additionally
// pins the original Workspace UUID; neither public login/session/request input
// nor a newly opened empty database can mint or change the mapping.
export async function startPostgresAccountSite(input: PostgresAccountSiteOptions) {
  const config = parse(input);
  canonicalAccountOrigin(config.origin);
  if (
    config.ownerOpenAI &&
    process.env.FUNDLIX_OWNER_ENVIRONMENT !== config.ownerOpenAI.environment
  )
    fail('ACCOUNT_OWNER_OPENAI_ENVIRONMENT');
  const ownerWatchMail = productionAccountWatchMail(process.env, {
    environment: config.ownerOpenAI?.environment,
    ownerCount: config.owners.length,
    origin: config.origin
  });
  const connectionString = configuredProjectPostgresUrl();
  if (!connectionString) fail('ACCOUNT_PG_RUNTIME_REQUIRED');
  const auth = await openPostgresBetterAuth(
    config,
    config.owners.map(({ subject }) => subject)
  );
  const workspaces = new Map<string, AccountWorkspace>();
  try {
    const root = await safeDirectory(config.projectRoot);
    for (const { subject, projectId } of config.owners) {
      const key = accountProjectBasename(subject);
      const projectDir = join(root, key);
      const mounted = await createLocalGuiWorkspace({
        projectDir,
        expectedExistingProjectId: projectId,
        origin: config.origin,
        ...(config.ownerOpenAI
          ? await existingOwnerOpenAIMount(
              config.ownerOpenAI,
              projectDir,
              projectId,
              config.ownerData
            )
          : { env: Object.freeze({}) }),
        ownerWatchMail,
        processRole: 'web'
      });
      workspaces.set(key, mounted);
    }
    const site = await startAccountSite({
      origin: config.origin,
      port: config.port,
      auth,
      preparedWorkspaces: workspaces,
      familyReview: createFamilyReview(
        config.owners.map(({ subject, projectId }) => ({
          projectDir: join(root, accountProjectBasename(subject)),
          projectId,
          connectionString
        }))
      )
    });
    let closing: Promise<void> | undefined;
    return Object.freeze({
      port: site.port,
      origin: site.origin,
      mode: config.ownerOpenAI ? 'postgres-owner-openai' : 'postgres-fixture-accounts',
      close() {
        return (closing ??= site.close().finally(() => auth.close()));
      }
    });
  } catch (error) {
    await Promise.allSettled([...workspaces.values()].map((w) => w.close()));
    await auth.close().catch(() => {});
    throw error;
  }
}
