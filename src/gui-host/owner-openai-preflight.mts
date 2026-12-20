import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  matchesOpenAIResponsesRoute,
  OPENAI_ASTRA_TEXT_MODEL
} from '../providers/openai-responses.mts';

const shape = (input: unknown, keys: readonly string[]): input is Record<string, unknown> =>
  input !== null &&
  typeof input === 'object' &&
  !Array.isArray(input) &&
  Object.keys(input).length === keys.length &&
  keys.every((key) => Object.hasOwn(input, key));
const projectId = (value: unknown) =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const digest = (value: unknown) =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) && !/^0+$/.test(value);

type Code =
  | 'PLAN_CONSISTENT_RUNTIME_NOT_CHECKED'
  | 'PLAN_INVALID'
  | 'EXISTING_OWNER_BINDING_REQUIRED'
  | 'BINDING_MISMATCH'
  | 'ASTRA_GENERAL_TOOLS_NOT_QUALIFIED'
  | 'OWNER_RESPONSES_ROUTE_INVALID'
  | 'INPUT_UNAVAILABLE'
  | 'USAGE';
const result = (code: Code) => ({
  schema: 'owner-openai-host-preflight@1' as const,
  planConsistent: code === 'PLAN_CONSISTENT_RUNTIME_NOT_CHECKED',
  code,
  runtime: 'not-checked' as const,
  activation: 'not-performed' as const
});

/**
 * Checks proposals against an independent binding supplied by the existing
 * authenticated host/worker controller, never the browser or candidate JSON.
 * This is a consistency check, not authority verification. It does not select
 * a Project, read a key, resolve a route, or authorize any future model call.
 */
export function inspectOwnerOpenAIPlan(plan: unknown, binding: unknown) {
  if (
    !shape(plan, ['schema', 'environment', 'projectId', 'priorConfigSha256', 'gateway']) ||
    plan.schema !== 'owner-openai-route-plan@1' ||
    (plan.environment !== 'stage' && plan.environment !== 'production') ||
    !projectId(plan.projectId) ||
    !digest(plan.priorConfigSha256) ||
    !shape(plan.gateway, [
      'mode',
      'protocol',
      'provider',
      'endpoint',
      'model',
      'apiKeyEnv',
      'maxOutputTokens'
    ]) ||
    typeof plan.gateway.maxOutputTokens !== 'number' ||
    !Number.isSafeInteger(plan.gateway.maxOutputTokens) ||
    plan.gateway.maxOutputTokens < 256 ||
    plan.gateway.maxOutputTokens > 32768
  )
    return result('PLAN_INVALID');
  if (
    !shape(binding, [
      'schema',
      'environment',
      'role',
      'scope',
      'persistence',
      'existingProject',
      'projectId',
      'configSha256'
    ]) ||
    binding.schema !== 'hosted-owner-existing-binding@1' ||
    (binding.environment !== 'stage' && binding.environment !== 'production') ||
    (binding.role !== 'web' && binding.role !== 'scheduled-worker') ||
    binding.scope !== 'owner' ||
    binding.persistence !== 'postgres@1' ||
    binding.existingProject !== true ||
    !projectId(binding.projectId) ||
    !digest(binding.configSha256)
  )
    return result('EXISTING_OWNER_BINDING_REQUIRED');
  if (
    plan.environment !== binding.environment ||
    plan.projectId !== binding.projectId ||
    plan.priorConfigSha256 !== binding.configSha256
  )
    return result('BINDING_MISMATCH');
  if (
    plan.gateway.model === OPENAI_ASTRA_TEXT_MODEL &&
    matchesOpenAIResponsesRoute(plan.gateway, 'astra')
  )
    return result('ASTRA_GENERAL_TOOLS_NOT_QUALIFIED');
  if (!matchesOpenAIResponsesRoute(plan.gateway)) return result('OWNER_RESPONSES_ROUTE_INVALID');
  return result('PLAN_CONSISTENT_RUNTIME_NOT_CHECKED');
}

async function readBoundedJson(path: string): Promise<unknown> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const limit = 8192,
      stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw Error('INPUT_UNAVAILABLE');
    const buffer = Buffer.alloc(limit + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > limit) throw Error('INPUT_UNAVAILABLE');
    return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(buffer.subarray(0, offset)));
  } finally {
    await file.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  let report = result('USAGE');
  if (args.length === 2 && args.every((arg) => !arg.startsWith('-'))) {
    try {
      const [plan, binding] = await Promise.all(args.map(readBoundedJson));
      report = inspectOwnerOpenAIPlan(plan, binding);
    } catch {
      report = result('INPUT_UNAVAILABLE');
    }
  }
  process.stdout.write(JSON.stringify(report) + '\n');
  process.exitCode = report.planConsistent ? 0 : report.code === 'USAGE' ? 2 : 1;
}
