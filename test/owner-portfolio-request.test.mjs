import assert from 'node:assert/strict';
import test from 'node:test';
import {
  handleOwnerPortfolioRequest,
  ownerPortfolioRoute
} from '../src/gui-host/owner-portfolio-request.mts';

function probe() {
  const calls = [];
  return {
    calls,
    async query(q) {
      calls.push(['query', q]);
      return 'query-result';
    },
    async panel(input) {
      calls.push(['panel', input]);
      return 'panel-result';
    },
    reply(status, value) {
      calls.push(['reply', status, value]);
    },
    reject(status, code) {
      throw Object.assign(Error(code), { status });
    }
  };
}

test('registers only the two portfolio workspace pathnames, not neighboring APIs', () => {
  assert.equal(ownerPortfolioRoute('/api/owner/portfolio/query'), 'query');
  assert.equal(ownerPortfolioRoute('/api/owner/portfolio/panel'), 'panel');
  for (const path of [
    '/api/owner/portfolio',
    '/api/owner/portfolio/query/',
    '/api/owner/portfolio/panel/more',
    '/api/owner/portfolio/overview',
    '/api/owner/planning'
  ])
    assert.equal(ownerPortfolioRoute(path), undefined);
});

test('each portfolio action invokes exactly its own operation and replies once', async () => {
  const h = probe();
  const panel = { action: 'view' };
  await handleOwnerPortfolioRequest('query', { question: 'Synthetic request' }, h);
  await handleOwnerPortfolioRequest('panel', panel, h);
  assert.deepEqual(h.calls, [
    ['query', 'Synthetic request'],
    ['reply', 200, 'query-result'],
    ['panel', panel],
    ['reply', 200, 'panel-result']
  ]);
});

test('invalid query bodies never reach portfolio, and panel and query errors keep distinct responses', async () => {
  const h = probe();
  for (const body of [null, {}, { question: 2 }, { question: 'x', persist: true }]) {
    await assert.rejects(handleOwnerPortfolioRequest('query', body, h), {
      status: 400,
      message: 'INVALID_PORTFOLIO_QUERY'
    });
  }
  assert.deepEqual(h.calls, []);
  const cause = Error('fixture store unavailable');
  const throws = async () => {
    throw cause;
  };
  await handleOwnerPortfolioRequest('panel', {}, { ...h, panel: throws });
  assert.deepEqual(h.calls, [['reply', 400, { error: 'INVALID_PORTFOLIO_REQUEST' }]]);
  await assert.rejects(
    handleOwnerPortfolioRequest('query', { question: 'x' }, { ...h, query: throws }),
    (e) => e === cause
  );
  assert.equal(h.calls.length, 1);
});
