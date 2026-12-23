// Provider wiring is shared data; validating a stored configuration must not load the Web host.
export const paidSearch = Object.freeze({
  'deepseek-search': Object.freeze({
    endpoint: 'https://api.deepseek.com/v1/tools/search',
    keyEnv: 'WEB_RESEARCH_DEEPSEEK_API_KEY',
    missing: 'GUI_DEEPSEEK_SEARCH_API_KEY_REQUIRED',
    label: 'DeepSeek Search (paid provider, 1–128 characters)'
  }),
  'yuanbao-search': Object.freeze({
    endpoint: 'https://api.wsa.cloud.tencent.com/SearchPro',
    keyEnv: 'WEB_RESEARCH_YUANBAO_API_KEY',
    missing: 'GUI_YUANBAO_SEARCH_API_KEY_REQUIRED',
    label: 'Tencent Yuanbao SearchPro (paid provider)'
  }),
  'yuanbao-mcp': Object.freeze({
    mcp: true,
    keyEnv: 'WEB_RESEARCH_YUANBAO_API_KEY',
    missing: 'GUI_YUANBAO_SEARCH_API_KEY_REQUIRED',
    label: 'Tencent Yuanbao SearchPro MCP (paid provider)'
  })
});
export const OWNER_SEARCH_PROVIDERS = Object.freeze([
  'exa-public-preview',
  ...Object.keys(paidSearch)
]);
