import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const decisions = [null, '', 'REVIEW_REQUIRED', 'CHANGES_REQUESTED', 'APPROVED'];

// A read-only hint for one PR. Neither review approval nor an empty queue authorizes a merge.
export function nextStep(pr) {
  if (!pr || !['OPEN', 'CLOSED', 'MERGED'].includes(pr.state)) return 'CHECK_TIMELINE';
  if (pr.state !== 'OPEN') return 'NOT_OPEN';
  if (typeof pr.isDraft !== 'boolean') return 'CHECK_TIMELINE';
  if (pr.isDraft) return 'AUTHOR_MARK_READY';
  if (
    !decisions.includes(pr.reviewDecision) ||
    !Array.isArray(pr.reviewRequests) ||
    !Array.isArray(pr.latestReviews)
  )
    return 'CHECK_TIMELINE';

  const requested = pr.reviewRequests.length > 0;
  // A pending reviewer need not be the person who requested changes.
  if (pr.reviewDecision === 'CHANGES_REQUESTED')
    return requested ? 'AUTHOR_AND_REVIEWER_CHECK_TIMELINE' : 'AUTHOR_ADDRESS_CHANGES';
  if (requested) return 'REQUESTED_REVIEWER';
  if (pr.reviewDecision === 'APPROVED') return 'CHECK_REMAINING_REQUIREMENTS';
  if (pr.reviewDecision === 'REVIEW_REQUIRED') return 'REVIEWER_NEEDED';
  // In repositories without required reviews, GitHub may return no aggregate decision.
  // Individual reviews might be dismissed, superseded or merely comments; don't infer a verdict.
  return pr.latestReviews.length === 0 ? 'FIRST_REVIEW_NOT_RECORDED' : 'CHECK_TIMELINE';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const pr = JSON.parse(readFileSync(0, 'utf8'));
    console.log(nextStep(pr));
  } catch {
    console.error('Unreadable PR snapshot. Reopen the pull request on GitHub.');
    process.exitCode = 1;
  }
}
