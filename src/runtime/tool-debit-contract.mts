// A persisted research-control@1 / daily-brief-budget@1 ledger may omit
// only these original, same-name dispatches. Classification is pure: generic
// sessions don't load the evidence catalog, business policy, or providers.
export function unmeteredResearchToolKind(name: string) {
  switch (name) {
    case 'compute_chart_formula':
    case 'calculate_change':
    case 'update_research_needs':
    case 'select_research_intent':
    case 'request_deep_research':
    case 'read_research_skill':
      return 'bounded-local';
    case 'render_financial_chart':
    case 'save_report':
    case 'send_answer_part':
      return 'delivery';
    default:
      return undefined;
  }
}

export function omitsToolDebit(active: boolean, proposed: string, effective = proposed) {
  return (
    active === true && proposed === effective && unmeteredResearchToolKind(proposed) !== undefined
  );
}
