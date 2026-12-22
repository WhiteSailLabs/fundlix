import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextStep } from '../examples/contribution-inbox/review.mjs';

const ready = {
  state: 'OPEN',
  isDraft: false,
  reviewDecision: null,
  reviewRequests: [],
  latestReviews: []
};

test('synthetic external PR: draft, ready, changes, review requested again, then approved', () => {
  const samples = [
    [{ ...ready, isDraft: true }, 'AUTHOR_MARK_READY'],
    [ready, 'FIRST_REVIEW_NOT_RECORDED'],
    [{ ...ready, reviewDecision: 'CHANGES_REQUESTED' }, 'AUTHOR_ADDRESS_CHANGES'],
    [
      { ...ready, reviewDecision: 'CHANGES_REQUESTED', reviewRequests: [{ login: 'reviewer' }] },
      'AUTHOR_AND_REVIEWER_CHECK_TIMELINE'
    ],
    [
      { ...ready, reviewDecision: 'REVIEW_REQUIRED', reviewRequests: [{ login: 'reviewer' }] },
      'REQUESTED_REVIEWER'
    ],
    [{ ...ready, reviewDecision: 'APPROVED' }, 'CHECK_REMAINING_REQUIREMENTS']
  ];
  for (const [snapshot, expected] of samples)
    assert.equal(nextStep(Object.freeze(snapshot)), expected);
});

test('no decision is not approval; a partial or contradictory history stays with the timeline', () => {
  assert.equal(
    nextStep({ ...ready, reviewDecision: '', latestReviews: [{ state: 'COMMENTED' }] }),
    'CHECK_TIMELINE'
  );
  assert.equal(nextStep({ ...ready, reviewDecision: 'UNKNOWN' }), 'CHECK_TIMELINE');
  assert.equal(nextStep({ ...ready, reviewRequests: undefined }), 'CHECK_TIMELINE');
  assert.equal(nextStep({ ...ready, isDraft: undefined }), 'CHECK_TIMELINE');
  assert.equal(nextStep({ ...ready, reviewDecision: 'REVIEW_REQUIRED' }), 'REVIEWER_NEEDED');
  assert.equal(
    nextStep({ ...ready, reviewDecision: 'APPROVED', reviewRequests: [{}] }),
    'REQUESTED_REVIEWER'
  );
  assert.equal(nextStep({ ...ready, state: 'MERGED' }), 'NOT_OPEN');
  assert.equal(nextStep({ ...ready, state: 'CLOSED' }), 'NOT_OPEN');
});
