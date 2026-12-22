type PortfolioRoute = 'query' | 'panel';
type JsonInput = Record<string, unknown> | null;

export function ownerPortfolioRoute(pathname: string): PortfolioRoute | undefined {
  switch (pathname) {
    case '/api/owner/portfolio/query':
      return 'query';
    case '/api/owner/portfolio/panel':
      return 'panel';
  }
}

// Origin, authenticated mount, workspace scope and bounded JSON decoding are
// checked by the server before dispatch. The portfolio receives no HTTP context.
export async function handleOwnerPortfolioRequest(
  route: PortfolioRoute,
  body: JsonInput,
  host: {
    query: (question: string) => Promise<unknown>;
    panel: (input: JsonInput) => Promise<unknown>;
    reply: (status: 200 | 400, value: unknown) => void;
    reject: (status: 400, code: 'INVALID_PORTFOLIO_QUERY') => never;
  }
): Promise<void> {
  if (route === 'panel') {
    try {
      return host.reply(200, await host.panel(body));
    } catch {
      return host.reply(400, { error: 'INVALID_PORTFOLIO_REQUEST' });
    }
  }
  if (!body || Object.keys(body).join() !== 'question' || typeof body.question !== 'string')
    return host.reject(400, 'INVALID_PORTFOLIO_QUERY');
  return host.reply(200, await host.query(body.question));
}
