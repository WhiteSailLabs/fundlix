import type { IncomingMessage } from 'node:http';
import {
  freezeMaterialSelection,
  listMaterialChoices,
  previewMaterialSelection,
  readMaterialSelection
} from '../research-project/material-selection.mts';
import { exact, inputFor, reject } from './request-input.mts';

type MaterialHost = {
  enabled: boolean;
  projectDir: string;
  projectId: string;
  signal: AbortSignal;
};

// The host has already checked Host, Origin, workspace scope, and POST method policy.
// This route owns evidence selection only; it never starts a research task.
export async function handleResearchMaterialRequest(
  req: IncomingMessage,
  target: string,
  host: MaterialHost
) {
  if (!host.enabled) reject(404, 'NOT_FOUND');
  if (req.headers['sec-fetch-site'] === 'cross-site') reject(403, 'GUI_ORIGIN_REQUIRED');
  const scope = { projectDir: host.projectDir, signal: host.signal };
  if (req.method === 'GET') {
    if (target === '/api/research-materials')
      return { status: 200, body: await listMaterialChoices(scope) };
    const match = /^\/api\/research-materials\/selections\/([a-f0-9]{64})$/.exec(target);
    if (match)
      return { status: 200, body: await readMaterialSelection({ ...scope, id: match[1] }) };
  }
  if (
    req.method === 'POST' &&
    (target === '/api/research-materials/preview' || target === '/api/research-materials/freeze')
  ) {
    const frozen = target.endsWith('/freeze');
    const input = await inputFor(req);
    if (!exact(input, frozen ? ['projectId', 'items', 'previewId'] : ['projectId', 'items']))
      reject(400, 'MATERIAL_SELECTION_INPUT');
    if (input.projectId !== host.projectId) reject(404, 'MATERIAL_SELECTION_NOT_FOUND');
    return frozen
      ? {
          status: 201,
          body: await freezeMaterialSelection({
            ...scope,
            items: input.items,
            previewId: input.previewId
          })
        }
      : { status: 200, body: await previewMaterialSelection({ ...scope, items: input.items }) };
  }
  return reject(404, 'NOT_FOUND');
}
