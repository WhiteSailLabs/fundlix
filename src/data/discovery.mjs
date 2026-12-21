// @ts-check
/**
 * @typedef {import('@modelcontextprotocol/sdk/client/index.js').Client} McpClient
 * @typedef {import('./connectors.mjs').Capability & {query: {metric: string, fund?: unknown}}} Series
 * @typedef {Record<string, unknown> & {status?: string, subject?: string, fund?: unknown}} Observation
 * @typedef {{capabilities: Series[], query(metric: string, date: {on: string}): Promise<Observation[]>}} DiscoveredProvider
 */
import { isDeepStrictEqual } from 'node:util';
import { makeMcp } from './connectors.mjs';

/** @param {unknown} ok @returns {asserts ok} */
function requireValid(ok) {
  if (!ok) throw new Error('INVALID_DATA_CATALOG');
}
/** @param {Pick<McpClient, 'callTool'>} client @param {string} name @param {Record<string, unknown>} args */
async function read(client, name, args) {
  // The MCP client defaults to CallToolResultSchema; its TS signature also includes the opt-in legacy schema.
  const result = /** @type {import('@modelcontextprotocol/sdk/types.js').CallToolResult} */ (
    await client.callTool({ name, arguments: args }, undefined, { timeout: 10000 })
  );
  requireValid(
    !result.isError &&
      result.structuredContent &&
      Buffer.byteLength(JSON.stringify(result.structuredContent)) <= 131072
  );
  return result.structuredContent;
}

// Native services declare a query template per series. The host owns the tool
// names and cutoff parameters. No provider text can add tools or permissions.
/** @param {Pick<McpClient,'callTool'>} client @param {string} id */
export async function discoverSeries(client, id) {
  /** @type {Record<string, DiscoveredProvider>} */
  const providers = Object.create(null);
  /** @type {unknown} */
  let cursor;
  let index = 0,
    pages = 0;
  do {
    requireValid(++pages <= 16);
    const reply = await read(client, 'list_data', cursor ? { cursor } : {});
    requireValid(Array.isArray(reply.items));
    for (const dataset of /** @type {{id?: unknown, series?: unknown}[]} */ (reply.items)) {
      if (!dataset.series) continue;
      requireValid(typeof dataset.id === 'string' && Array.isArray(dataset.series));
      // Complete descriptor and observation fields are validated by the Bridge before publication.
      for (const cap of /** @type {Series[]} */ (dataset.series)) {
        requireValid(++index <= 128 && cap.query?.metric === cap.metric);
        providers[id + ':' + index] = {
          capabilities: [cap],
          async query(metric, { on }) {
            requireValid(metric === cap.metric);
            const value = await read(client, 'query_data', {
              dataset: dataset.id,
              query: { ...cap.query, on, knownBy: null }
            });
            if (value.status === 'missing' && value.observation === null) return [];
            const row = /** @type {Observation|undefined|null} */ (value.observation);
            requireValid(
              value.status === 'available' &&
                row?.status === 'available' &&
                /** @type {const} */ (['metric', 'unit', 'basis', 'currency']).every(
                  (key) => row[key] === cap[key]
                ) &&
                (cap.query.fund
                  ? isDeepStrictEqual(row.fund, cap.query.fund)
                  : row.subject === cap.subject)
            );
            return [row];
          }
        };
      }
    }
    cursor = reply.nextCursor;
    requireValid(
      cursor == null || (typeof cursor === 'string' && cursor.length > 0 && cursor.length <= 256)
    );
  } while (cursor);
  requireValid(index > 0);
  return providers;
}
/** @param {import('./connectors.mjs').McpTransport} config @param {string} id */
export async function openCatalog(config, id) {
  const { client } = await makeMcp(config);
  try {
    const providers = await discoverSeries(client, id);
    return { providers, close: () => client.close() };
  } catch {
    await client.close().catch(() => {});
    throw new Error('DATA_CATALOG_UNAVAILABLE');
  }
}
