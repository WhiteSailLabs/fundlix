// Synthetic selection fixture only. No executable production or model input.
import { createHash } from 'node:crypto';

export function fixtureSelection(cases) {
  // Render keys in the canonical order of the pinned Eval selection.
  const selection = {
    casebookSha256: 'a'.repeat(64),
    rubricVersion: '2',
    schema: 'fundlix-eval-frozen-selection@1',
    seed: 'offline-selection-fixture',
    strata: ['change', 'fixed', 'seeded'].map((group) => {
      const candidates = cases
        .filter((c) => c.group === group)
        .map((c) => c.caseId)
        .sort();
      return {
        candidates,
        count: candidates.length,
        id: group === 'change' ? 'changes' : group,
        selected: [...candidates]
      };
    })
  };
  return {
    selection,
    eval: {
      selectionSha256: createHash('sha256')
        .update(JSON.stringify(selection, null, 2) + '\n')
        .digest('hex')
    }
  };
}
