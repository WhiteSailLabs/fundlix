import type { ConfigInput, ProjectConfig } from './contracts.mts';
import { canonical, fail, hex, integer, keys } from './record-shape.mts';
import { normalizeChildExecution, normalizeChildMethod } from '../child/execution-profile.mts';
import { PROFILE as PUBLIC_SOFR_PROFILE, isSofrDate } from '../data/public-sofr-profile.mjs';
import { validateInteractionConfig } from '../human/interaction.mts';
import { normalizeKnowledgeConfig } from '../knowledge/index.mts';
import {
  GO_DEEPSEEK_MODEL,
  GO_GLM_EFFORT_PREVIEW,
  matchesGoGlmEffortRoute,
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../providers/chat.mts';
import { GEMINI_FREE_MODEL, GEMINI_FREE_MODEL_ALTERNATE } from '../providers/gemini-free.mts';
import {
  matchesOpenAIResponsesRoute,
  OWNER_OPENAI_PRIMARY_PROFILE
} from '../providers/openai-responses.mts';
import { createTaskTime } from '../runtime/temporal.mts';
import { ON_DEMAND_TOOL_MENU } from '../tools/research-tool-menu.mts';
import { OWNER_SEARCH_PROVIDERS } from '../web/search-providers.mts';
import { RESEARCH_DELIVERY } from './delivery-parts.mts';

const CAPABILITIES = [
  'report',
  'calculation',
  'csv',
  'memory',
  'child',
  'pdf',
  'response',
  'schedule',
  'compaction',
  'task-time',
  'trusted-tools',
  'knowledge'
];

export function isOpenAITextOnly(config: ConfigInput) {
  return (
    config.openAIResponsesProfile === 'text-only@1' ||
    config.openAIResponsesProfile === 'text-only-pinned@1' ||
    config.openAIResponsesProfile === 'text-only-astra@1' ||
    config.openAIResponsesProfile === 'text-only-comparison@1'
  );
}

// Source-less final answers are an explicit owner mode, not a weakening
// of ordinary Project source/report requirements.
export function supportsOwnerFreeform(config: ConfigInput) {
  const g = config?.gateway;
  return (
    g?.mode === 'live' &&
    ((g.provider === OPENCODE_GO_OWNER_PROVIDER && g.endpoint === OPENCODE_GO_CURRENT_ENDPOINT) ||
      (config.openAIResponsesProfile === OWNER_OPENAI_PRIMARY_PROFILE &&
        matchesOpenAIResponsesRoute(g))) &&
    config.capabilities.length === 1 &&
    config.capabilities[0] === 'report' &&
    config.allowedTools === undefined
  );
}

export function validateResearchConfig(input: ConfigInput): ProjectConfig {
  keys(input, [
    'schemaVersion',
    'gateway',
    'capabilities',
    'allowedTools',
    'childMethod',
    'compaction',
    'limits',
    'timeZone',
    'trustedPackages',
    'interaction',
    'childExecution',
    'knowledge',
    'knowledgeQuery',
    'contextBytes',
    'contextWorkingSetBytes',
    'ownerConnectivity',
    'ownerReasoningEffort',
    'ownerGoMimoFallback',
    'openAIResponsesProfile',
    'publicSofrDate',
    'ownerOpenAIResponses',
    'ownerGeminiFree',
    'toolMenu',
    'researchDelivery'
  ]);
  if (
    input.contextWorkingSetBytes !== undefined &&
    !integer(input.contextWorkingSetBytes, 1, 1048576)
  )
    fail('PROJECT_CONTEXT_WORKING_SET_BYTES');
  if (input.contextBytes !== undefined && !integer(input.contextBytes, 1, 1048576))
    fail('PROJECT_CONTEXT_BYTES');
  if (input.schemaVersion !== 'research-project@1') fail('PROJECT_CONFIG_VERSION');
  if (
    input.researchDelivery !== undefined &&
    (input.researchDelivery !== RESEARCH_DELIVERY ||
      input.capabilities?.some((c) => ['schedule', 'child'].includes(c)) ||
      input.knowledgeQuery)
  )
    fail('PROJECT_RESEARCH_DELIVERY_SCOPE');
  const g = input.gateway;
  keys(g, [
    'mode',
    'provider',
    'protocol',
    'model',
    'endpoint',
    'apiKeyEnv',
    'stream',
    ...(g?.protocol === 'responses' ? ['maxOutputTokens'] : [])
  ]);
  if (
    !['live', 'fixture'].includes(g.mode) ||
    typeof g.provider !== 'string' ||
    !g.provider ||
    typeof g.model !== 'string' ||
    !g.model ||
    (g.mode === 'live'
      ? g.protocol !== 'chat-completions' && g.protocol !== 'responses'
      : g.protocol !== 'fixture@1')
  )
    fail('PROJECT_GATEWAY_CONFIG');
  if (g.mode === 'live') {
    let url;
    try {
      url = new URL(g.endpoint);
    } catch {
      fail('PROJECT_GATEWAY_CONFIG');
    }
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.hash ||
      url.search ||
      !/^https:\/\//.test(g.endpoint) ||
      !/^[_A-Z][_A-Z0-9]{0,99}$/.test(g.apiKeyEnv)
    )
      fail('PROJECT_GATEWAY_CONFIG');
  }
  if (
    input.ownerReasoningEffort !== undefined &&
    (input.ownerReasoningEffort !== GO_GLM_EFFORT_PREVIEW || !matchesGoGlmEffortRoute(g))
  )
    fail('PROJECT_REASONING_EFFORT_UNSUPPORTED');
  if (g.stream !== undefined && typeof g.stream !== 'boolean') fail('PROJECT_GATEWAY_CONFIG');
  if (
    !Array.isArray(input.capabilities) ||
    !input.capabilities.includes('report') ||
    new Set(input.capabilities).size !== input.capabilities.length ||
    input.capabilities.some((v) => !CAPABILITIES.includes(v))
  )
    fail('PROJECT_CAPABILITIES');
  const publicSofr = input.openAIResponsesProfile === PUBLIC_SOFR_PROFILE;
  const primaryOwner = input.openAIResponsesProfile === OWNER_OPENAI_PRIMARY_PROFILE;
  if (
    publicSofr
      ? !isSofrDate(input.publicSofrDate) ||
        input.limits?.model !== 2 ||
        input.limits?.maxRounds !== 2 ||
        input.limits?.tool !== 1 ||
        input.limits?.maxTools !== 1
      : input.publicSofrDate !== undefined
  )
    fail('PROJECT_PUBLIC_SOFR_CONFIG');
  if (
    input.openAIResponsesProfile !== undefined &&
    (g.protocol !== 'responses' || (!publicSofr && !isOpenAITextOnly(input) && !primaryOwner))
  )
    fail('PROJECT_OPENAI_RESPONSES_CONFIG');
  if (g.protocol === 'responses') {
    // Source-bound PDF remains the default. Text-only requires a separate
    // exact stored profile, and neither native route inherits owner options.
    keys(input, [
      'schemaVersion',
      'gateway',
      'limits',
      'contextBytes',
      'capabilities',
      'openAIResponsesProfile',
      ...(primaryOwner ? ['ownerConnectivity'] : []),
      ...(publicSofr ? ['publicSofrDate'] : [])
    ]);
    if (
      !matchesOpenAIResponsesRoute(
        g,
        input.openAIResponsesProfile === 'text-only-comparison@1'
          ? 'comparison'
          : publicSofr || input.openAIResponsesProfile === 'text-only-astra@1'
            ? 'astra'
            : input.openAIResponsesProfile === 'text-only-pinned@1'
              ? 'pinned-public'
              : 'default'
      ) ||
      (!(
        input.openAIResponsesProfile === 'text-only-comparison@1' && g.maxOutputTokens === undefined
      ) &&
        !integer(g.maxOutputTokens, 256, 32768)) ||
      (publicSofr || primaryOwner || isOpenAITextOnly(input)
        ? input.capabilities.length !== 1 || input.capabilities[0] !== 'report'
        : input.capabilities.length !== 2 || !input.capabilities.includes('pdf'))
    )
      fail('PROJECT_OPENAI_RESPONSES_CONFIG');
  }
  if (
    input.ownerGoMimoFallback !== undefined &&
    (input.ownerGoMimoFallback !== 'exact-go-model-not-found@1' ||
      g.mode !== 'live' ||
      g.provider !== OPENCODE_GO_OWNER_PROVIDER ||
      g.endpoint !== OPENCODE_GO_CURRENT_ENDPOINT ||
      g.model !== GO_DEEPSEEK_MODEL ||
      !supportsOwnerFreeform(input))
  )
    fail('PROJECT_GO_MIMO_FALLBACK_UNSUPPORTED');
  if (input.ownerOpenAIResponses !== undefined) {
    const route = input.ownerOpenAIResponses;
    keys(route, ['profile', 'maxOutputTokens', 'maxAttempts']);
    if (
      g.mode !== 'live' ||
      g.provider !== OPENCODE_GO_OWNER_PROVIDER ||
      g.endpoint !== OPENCODE_GO_CURRENT_ENDPOINT ||
      !supportsOwnerFreeform(input) ||
      route.profile !== 'owner-gpt-6-1-terra@1' ||
      !integer(route.maxOutputTokens, 256, 32768) ||
      !integer(route.maxAttempts, 1, 100)
    )
      fail('PROJECT_OPENAI_RESPONSES_CONFIG');
  }
  if (input.ownerGeminiFree !== undefined) {
    const route = input.ownerGeminiFree;
    keys(route, ['model', 'maxOutputTokens', 'maxAttempts']);
    if (
      !input.ownerOpenAIResponses ||
      !supportsOwnerFreeform(input) ||
      ![GEMINI_FREE_MODEL, GEMINI_FREE_MODEL_ALTERNATE].includes(route.model) ||
      !integer(route.maxOutputTokens, 256, 4096) ||
      !integer(route.maxAttempts, 1, 100)
    )
      fail('PROJECT_GEMINI_FREE_CONFIG');
  }
  if (input.ownerReasoningEffort !== undefined && !supportsOwnerFreeform(input))
    fail('PROJECT_REASONING_EFFORT_UNSUPPORTED');
  if (input.interaction !== undefined) {
    if (!input.capabilities.includes('response')) fail('PROJECT_RESPONSE_NOT_ENABLED');
    validateInteractionConfig(input.interaction);
  }
  if (input.knowledge !== undefined) {
    if (!input.capabilities.includes('knowledge')) fail('PROJECT_KNOWLEDGE_NOT_ENABLED');
    normalizeKnowledgeConfig(input.knowledge);
  }
  if (input.knowledgeQuery !== undefined) {
    const q = input.knowledgeQuery;
    keys(q, [
      'schemaVersion',
      'sourceManifestSha256',
      'modelManifestSha256',
      'pageEvidenceSha256',
      'maxTokens',
      'maxQueries'
    ]);
    if (
      q.schemaVersion !== 'local-knowledge-query@1' ||
      !['sourceManifestSha256', 'modelManifestSha256', 'pageEvidenceSha256'].every((k) =>
        hex(q[k])
      ) ||
      !integer(q.maxTokens, 1, 1048576) ||
      !integer(q.maxQueries, 1, 16) ||
      input.knowledge?.algorithm !== 'hybrid' ||
      !input.capabilities.includes('knowledge') ||
      input.capabilities.some((c) => !['report', 'knowledge'].includes(c))
    )
      fail('PROJECT_KNOWLEDGE_QUERY_SCOPE');
  }
  if (
    input.toolMenu !== undefined &&
    (input.toolMenu !== ON_DEMAND_TOOL_MENU ||
      input.capabilities.some((cap) => ['schedule', 'child', 'trusted-tools'].includes(cap)))
  )
    fail('PROJECT_TOOL_MENU_CONFIG');
  if (input.ownerConnectivity !== undefined) {
    const c = input.ownerConnectivity;
    keys(c, ['web', 'search', 'searchAlternates', 'wind', 'linkedPdf', 'evidenceReadOutcomes']);
    if (
      !supportsOwnerFreeform(input) ||
      !Object.keys(c).length ||
      (c.web !== undefined && c.web !== true) ||
      (c.wind !== undefined && c.wind !== true) ||
      (c.linkedPdf !== undefined && (c.linkedPdf !== true || c.web !== true)) ||
      (c.evidenceReadOutcomes !== undefined &&
        (c.evidenceReadOutcomes !== true || c.web !== true)) ||
      (c.search !== undefined && (!OWNER_SEARCH_PROVIDERS.includes(c.search) || c.web !== true)) ||
      (c.searchAlternates !== undefined &&
        (c.search !== 'exa-public-preview' ||
          !Array.isArray(c.searchAlternates) ||
          !c.searchAlternates.length ||
          new Set(c.searchAlternates).size !== c.searchAlternates.length ||
          c.searchAlternates.some(
            (provider) =>
              provider === 'exa-public-preview' || !OWNER_SEARCH_PROVIDERS.includes(provider)
          )))
    )
      fail('PROJECT_OWNER_CONNECTIVITY');
  }
  const caps = input.capabilities;
  if (caps.includes('response') && caps.includes('schedule'))
    fail('PROJECT_RESPONSE_SCHEDULE_UNSUPPORTED');
  if (caps.includes('knowledge') && caps.includes('schedule'))
    fail('PROJECT_KNOWLEDGE_SCHEDULE_UNSUPPORTED');
  if (caps.includes('response') && caps.includes('child'))
    fail('PROJECT_RESPONSE_CHILD_UNSUPPORTED');
  if (caps.includes('schedule') && caps.includes('child'))
    fail('PROJECT_SCHEDULE_CHILD_UNSUPPORTED');
  if (input.childExecution !== undefined) {
    if (!caps.includes('child')) fail('PROJECT_CHILD_REQUIRED');
    if (input.childMethod !== undefined) fail('PROJECT_CHILD_CONFIG_CONFLICT');
    normalizeChildExecution(input.childExecution);
  }
  if (input.childMethod !== undefined) {
    if (!caps.includes('child')) fail('PROJECT_CHILD_REQUIRED');
    normalizeChildMethod(input.childMethod);
  }
  if (
    input.allowedTools !== undefined &&
    (!Array.isArray(input.allowedTools) ||
      !input.allowedTools.length ||
      new Set(input.allowedTools).size !== input.allowedTools.length ||
      input.allowedTools.some((t) => typeof t !== 'string' || !/^[_a-z][_a-z0-9]{0,63}$/.test(t)))
  )
    fail('PROJECT_TOOL_ALLOWLIST');
  if (
    input.allowedTools?.includes('read_pdf_cell') &&
    !input.allowedTools.includes('read_pdf_page')
  )
    fail('PROJECT_PDF_CELL_REQUIRES_PAGE');
  const limits = {
    maxRounds: 20,
    maxTools: 32,
    timeoutMs: 300000,
    model: 24,
    tool: 40,
    ...input.limits
  };
  keys(limits, ['maxRounds', 'maxTools', 'timeoutMs', 'model', 'tool']);
  if (
    !integer(limits.maxRounds, 1, 100) ||
    !integer(limits.maxTools, 1, 100) ||
    !integer(limits.timeoutMs, 1000, 3600000) ||
    !integer(limits.model, 1, 100) ||
    !integer(limits.tool, 1, 200)
  )
    fail('PROJECT_LIMITS');
  if (input.compaction !== undefined) {
    keys(input.compaction, [
      'thresholdBytes',
      'summaryTimeoutMs',
      'maxSummaryRounds',
      'pressureMode'
    ]);
    if (
      !caps.includes('compaction') ||
      (input.compaction.pressureMode !== undefined &&
        input.compaction.pressureMode !== 'encoded-request@1') ||
      !integer(input.compaction.thresholdBytes, 1, 1048576) ||
      !integer(input.compaction.summaryTimeoutMs ?? 10000, 1, 120000) ||
      !integer(input.compaction.maxSummaryRounds ?? 4, 1, 24)
    )
      fail('PROJECT_COMPACTION_CONFIG');
  }
  if (input.timeZone !== undefined) {
    if (!caps.includes('task-time')) fail('PROJECT_TASK_TIME_REQUIRED');
    createTaskTime({ timeZone: input.timeZone });
  }
  if (input.trustedPackages !== undefined) {
    if (
      !caps.includes('trusted-tools') ||
      !Array.isArray(input.trustedPackages) ||
      input.trustedPackages.length > 8
    )
      fail('PROJECT_TRUSTED_PACKAGES');
    for (const p of input.trustedPackages) {
      keys(p, ['modulePath', 'sha256', 'trustedCodeApproved']);
      if (
        typeof p.modulePath !== 'string' ||
        !p.modulePath ||
        !hex(p.sha256) ||
        p.trustedCodeApproved !== true
      )
        fail('PROJECT_TRUSTED_PACKAGES');
    }
  }
  if (caps.includes('child') && input.trustedPackages?.length)
    fail('PROJECT_PLUGIN_CHILD_UNSUPPORTED');
  return JSON.parse(canonical({ ...input, limits, capabilities: [...caps].sort() }));
}
