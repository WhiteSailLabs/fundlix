// Shared by the observed CLI load test and the static dependency test.
export const productModules =
  /^(?:gui[/.-]|guest-ui[/]|finance[/]|portfolio[-/]|owner-portfolio|financial-chart|filing-answer|research-(?:project[/])?(?:control|budget)-policy|research-project[/.-]|home-recommendations[/.-]|daily-brief|account[/.-]|schedule-delivery[/]|watch-worker)/;

export function isAgentBoundary(path) {
  if (path === 'node:sqlite') return true;
  if (!path.startsWith('src/')) return false;
  const leaf = path.slice('src/'.length);
  return productModules.test(leaf);
}
