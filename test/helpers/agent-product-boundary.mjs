// Shared by the observed CLI load test and the static dependency test.
// These projection leaves consume already-committed facts without opening a Project or a store.
export const sharedProjections = [
  'research-project/needs-input.mts',
  'research-project/needs.mts',
  'research-project/delivery-contract.mts',
  'research-project/delivery-parts.mts'
];
export const productModules =
  /^(?:gui[/.-]|guest-ui[/]|finance[/]|portfolio[-/]|owner-portfolio|financial-chart|filing-answer|research-(?:project[/])?(?:control|budget)-policy|research-project[/.-]|home-recommendations[/.-]|daily-brief|account[/.-]|schedule-delivery[/]|watch-worker)/;
const shared = new Set(sharedProjections);

export function isAgentBoundary(path) {
  if (path === 'node:sqlite') return true;
  if (!path.startsWith('src/')) return false;
  const leaf = path.slice('src/'.length);
  return !shared.has(leaf) && productModules.test(leaf);
}
