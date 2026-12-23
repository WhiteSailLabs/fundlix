// Read and validate a project and its existing capacity owner without importing the research task orchestrator.
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { readPostgresAdmissionGroup } from '../admission/owner.mts';
import { sha256 } from '../artifacts/source.mts';
import { OWNER_OPENAI_PRIMARY_PROFILE } from '../providers/openai-responses.mts';
import { safeDirectory } from '../storage/files.mts';
import { validateResearchConfig } from './config.mts';
import type { Group, ProjectConfig, ProjectRecord, ProjectRef } from './contracts.mts';
import { projectPostgres } from './persistence.mts';
import { readProjectJson } from './project-json.mts';
import { canonical, fail, keys } from './record-shape.mts';

export type ProjectBinding = NonNullable<ReturnType<typeof projectPostgres>> | null;
export const PROJECT_V1 = 'research-project-record@1',
  PROJECT_V2 = 'research-project-record@2';
export const projectValueHash = (v: unknown) => sha256(canonical(v));

export async function postgresBinding(projectDir: string) {
  // projectPostgres rejects absent connection strings before returning a binding.
  const db = projectPostgres(
    await readProjectJson<ProjectRecord>(join(projectDir, 'project.json'))
  );
  if (!db) return undefined;
  if (!db.connectionString) fail('PROJECT_POSTGRES_URL_REQUIRED');
  return { workspace: db.workspace, connectionString: db.connectionString };
}

// Project locates the existing Admission owner. It never settles its tickets.
export function capacityBinding(config: ProjectConfig, projectVersion: string) {
  if (projectVersion === PROJECT_V1)
    return { policy: 'gateway-config@1', groupId: projectValueHash(config.gateway) };
  if (projectVersion !== PROJECT_V2) fail('PROJECT_CONFIG_VERSION');
  // URL.hash/search are empty for bare delimiters, but href retains them. A
  // fragment never reaches HTTP; it must not mint another capacity identity.
  if (config.gateway.mode === 'live' && /[?#]/.test(config.gateway.endpoint))
    fail('PROJECT_GATEWAY_CONFIG');
  const g = config.gateway,
    domain =
      g.mode === 'live'
        ? { mode: 'live', endpoint: new URL(g.endpoint).href }
        : { mode: 'fixture' };
  return { policy: 'project-endpoint-capacity@1', groupId: 'endpoint-' + projectValueHash(domain) };
}

export async function requireCapacityRegistration(
  projectDir: string,
  group: Group,
  binding?: ProjectBinding
) {
  if (group.policy === 'gateway-config@1') return;
  let record;
  try {
    record = await readProjectJson(
      join(projectDir, 'admission-owners', group.groupId + '.json'),
      2048
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') fail('PROJECT_CAPACITY_OWNER_MISSING');
    throw error;
  }
  if (canonical(record) !== canonical(group)) fail('PROJECT_CAPACITY_BINDING_CHANGED');
  const postgres = binding === undefined ? await postgresBinding(projectDir) : binding;
  if (postgres) {
    try {
      await readPostgresAdmissionGroup({ ...postgres, namespace: group.groupId }, group.groupId);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ADMISSION_OWNER_MISSING')
        fail('PROJECT_CAPACITY_OWNER_MISSING');
      throw error;
    }
    return;
  }
  try {
    const directory = await safeDirectory(join(projectDir, 'admission', group.groupId)),
      stat = await lstat(join(directory, 'admission.sqlite'));
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail('UNSAFE_ADMISSION_FILE');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') fail('PROJECT_CAPACITY_OWNER_MISSING');
    throw error;
  }
}

export async function readProjectRecord(projectDir: string): Promise<ProjectRecord> {
  projectDir = await safeDirectory(projectDir);
  const record = await readProjectJson<ProjectRecord>(join(projectDir, 'project.json'));
  keys(record, ['schemaVersion', 'projectId', 'config', 'configSha256', 'persistence']);
  if (
    ![PROJECT_V1, PROJECT_V2].includes(record.schemaVersion) ||
    projectValueHash(record.config) !== record.configSha256
  )
    fail('PROJECT_CONFIG_CHANGED');
  validateResearchConfig(record.config);
  projectPostgres(record);
  if (
    record.config.openAIResponsesProfile === OWNER_OPENAI_PRIMARY_PROFILE &&
    record.persistence !== 'postgres@1'
  )
    fail('PROJECT_OWNER_OPENAI_POSTGRES_REQUIRED');
  let current;
  try {
    current = await readProjectJson<ProjectRecord>(join(projectDir, 'config-current.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (current !== undefined) {
    keys(current, ['schemaVersion', 'projectId', 'config', 'configSha256', 'persistence']);
    if (
      current.persistence !== record.persistence ||
      current.schemaVersion !== record.schemaVersion ||
      current.projectId !== record.projectId ||
      projectValueHash(current.config) !== current.configSha256
    )
      fail('PROJECT_CONFIG_CHANGED');
    validateResearchConfig(current.config);
    if (
      current.config.openAIResponsesProfile === OWNER_OPENAI_PRIMARY_PROFILE &&
      current.persistence !== 'postgres@1'
    )
      fail('PROJECT_OWNER_OPENAI_POSTGRES_REQUIRED');
    return current;
  }
  return record;
}
export async function inspectResearchProject({
  projectDir,
  expectedPostgresProjectId
}: ProjectRef & { expectedPostgresProjectId?: string }) {
  const project = await readProjectRecord(projectDir);
  const postgres = projectPostgres(project);
  if (expectedPostgresProjectId !== undefined) {
    if (!postgres) fail('PROJECT_POSTGRES_FRESH_WORKSPACE_REQUIRED');
    if (project.projectId !== expectedPostgresProjectId) fail('PROJECT_POSTGRES_BINDING_MISMATCH');
  }
  if (postgres)
    await requireCapacityRegistration(
      projectDir,
      capacityBinding(project.config, project.schemaVersion),
      postgres
    );
  return project;
}
