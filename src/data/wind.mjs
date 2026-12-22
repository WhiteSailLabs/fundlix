// @ts-check
import { validateWindQuery, verifyWindResult } from '../adapters/wind/daily-close-contract.mts';
// One explicitly selected instrument and one upstream request per configured window.
/** @param {unknown} input @param {Pick<Awaited<ReturnType<typeof import('../adapters/wind/owner-host.mts').openOwnerWind>>['extensions'][number],'execute'>} tool */
export function windProvider(input, tool) {
  validateWindQuery(input);
  const query = Object.freeze({ ...input });
  const { windCode, beginDate, endDate } = query;
  const metric = 'market.close.daily';
  /** @type {ReturnType<typeof read> | undefined} */
  let requested;
  async function read() {
    const value = await tool.execute(query);
    verifyWindResult(value, { call: { arguments: query } });
    return value;
  }
  return {
    capabilities: [
      {
        metric,
        title: '场内未复权日收盘价',
        revision: '1',
        subject: windCode,
        unit: 'exchange-price-unit',
        currency: null,
        basis: 'close-unadjusted'
      }
    ],
    /** @param {string} id @param {{on:string}} date */
    async query(id, { on }) {
      if (id !== metric || on < beginDate || on > endDate) throw new Error('OUTSIDE_WIND_SCOPE');
      const data = await (requested ??= read());
      const row = data.rows.find((r) => r.date === on);
      return row
        ? [
            {
              value: String(row.close),
              observedOn: on,
              disclosedOn: null,
              source: {
                provider: data.source.provider,
                reference: [data.source.tool, windCode, on].join(':'),
                identityEvidence:
                  data.identityConfirmation === 'response-column'
                    ? 'verified-response'
                    : 'request-only'
              }
            }
          ]
        : [];
    }
  };
}
/** @param {{query: unknown}} config */
export async function openWindConnection(config) {
  // Only the explicitly enabled connection needs a credential-holding operator host.
  const { openOwnerWind, prepareOwnerWind } = await import('../adapters/wind/owner-host.mts');
  const host = await openOwnerWind({ settings: prepareOwnerWind(true) });
  return { provider: windProvider(config.query, host.extensions[0]), close: host.close };
}
