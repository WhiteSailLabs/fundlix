import { join } from 'node:path';
import { privateRead, fail } from './auth-engine.mts';

const slots = [
  { name: 'deepseek', providers: ['deepseek-search'], variable: 'WEB_RESEARCH_DEEPSEEK_API_KEY' },
  {
    name: 'yuanbao',
    providers: ['yuanbao-search', 'yuanbao-mcp'],
    variable: 'WEB_RESEARCH_YUANBAO_API_KEY'
  }
];

// The authenticated Project selects allowed providers. Never use ambient
// credentials or a file intended for another deployment.
export async function accountSearchCredentials(
  directory: string,
  environment: 'stage' | 'production',
  connectivity?: { search?: string; searchAlternates?: readonly string[] }
) {
  const selected = [connectivity?.search, ...(connectivity?.searchAlternates ?? [])];
  const env: Record<string, string> = {};
  for (const slot of slots) {
    if (!slot.providers.some((name) => selected.includes(name))) continue;
    try {
      const value = (
        await privateRead(
          join(directory, 'fundlix-search-' + slot.name + '-' + environment + '.key'),
          1024
        )
      ).replace(/\r?\n$/, '');
      if (!/^[!-~]+$/.test(value)) fail('ACCOUNT_SEARCH_CREDENTIAL');
      env[slot.variable] = value;
    } catch {
      fail('ACCOUNT_SEARCH_CREDENTIAL');
    }
  }
  return env;
}
