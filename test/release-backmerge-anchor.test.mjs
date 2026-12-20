import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { releasePlanEvidence } from '../scripts/release-preflight-plan.mjs';

const { firstParentReleaseRange, reviewedBackMergeArgs } = releasePlanEvidence;
const stableRef = 'refs/tags/v9.0.0';

function fixture(
  t,
  { core = false, extra = false, wrongOuter = false, alien = false, twoBases = false } = {}
) {
  const parent = resolve('test-output');
  mkdirSync(parent, { recursive: true });
  const tmp = mkdtempSync(join(parent, 'anchor-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const repo = join(tmp, 'candidate');
  mkdirSync(repo, { mode: 0o700 });
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
  const put = (path, contents) => {
    const f = join(repo, path);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, contents);
  };
  const commit = (message) => {
    git('add', '.');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const tree = (sha) => git('rev-parse', sha + '^{tree}');
  const make = (t, parents, message) =>
    git('commit-tree', t, ...parents.flatMap((p) => ['-p', p]), '-m', message);
  const path = core ? 'src/runtime.mjs' : 'docs-site/public/try/index.html';
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Offline graph fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  put(path, 'Original\n');
  put('package.json', '{"version":"9.0.0"}\n');
  const base = commit('Common base');
  git('switch', '-qc', 'release-side');
  put(path, 'Stable copy\n');
  put('stable-only.md', 'Stable branch change\n');
  let stable = commit('Official tag candidate');
  git('switch', '-q', 'main');
  put(path, 'Main copy\n');
  put('main-only.md', 'Concurrent main change\n');
  let main = commit('Main-only change');
  let common = base;
  if (twoBases) {
    const left = stable;
    stable = make(tree(stable), [stable, main], 'Stable crisscross');
    main = make(tree(main), [main, left], 'Main crisscross');
    git('update-ref', 'refs/heads/main', main);
    common = left;
  }
  git('tag', 'v9.0.0', stable);
  put(path, 'Main copy\nStable copy\n');
  put('stable-only.md', 'Stable branch change\n');
  if (extra) put('src/unexpected.mjs', 'Unapproved nonconflicting path\n');
  git('add', '.');
  const resolved = git('write-tree');
  const unapprovedStable = alien
    ? make(tree(stable), [stable], 'Arbitrary release side tip')
    : stable;
  const inner = make(resolved, [main, unapprovedStable], 'Reviewed site conflict resolution');
  const outer = make(
    wrongOuter ? tree(main) : resolved,
    [main, inner],
    'Owner merges back-merge PR'
  );
  git('update-ref', 'refs/heads/main', outer);
  put('change.md', 'First-party new product change\n');
  const candidate = commit('Actual release change');
  const tuple = (side) => git('ls-tree', side, '--', path).split('\t')[0];
  const proof = {
    schema: 'fundlix-reviewed-backmerge-anchor@1',
    stableRef,
    stableCommit: stable,
    candidateSha: candidate,
    outer,
    inner,
    main,
    mergeBase: common,
    pullRequest: 100,
    conflicts: [
      {
        path,
        base: tuple(common),
        main: tuple(main),
        stable: tuple(stable),
        resolved: tuple(outer)
      }
    ]
  };
  return { tmp, repo, git, tree, make, put, commit, stable, main, inner, outer, candidate, proof };
}

const opts = (proof) => ({ previousTag: 'v9.0.0', backMergeReview: proof });

test('accepts an exact one-layer GitHub wrapper and exactly reviewed site conflict, never as release change evidence', (t) => {
  const f = fixture(t);
  assert.throws(
    () => firstParentReleaseRange(f.repo, f.stable, f.candidate),
    /STABLE_TAG_NOT_IN_BOUNDED_FIRST_PARENT_HISTORY/
  );
  const range = firstParentReleaseRange(f.repo, f.stable, f.candidate, opts(f.proof));
  assert.deepEqual(range, [f.candidate, f.main]);
  assert(!range.includes(f.outer) && !range.includes(f.inner) && !range.includes(f.stable));
  assert.throws(
    () =>
      firstParentReleaseRange(
        f.repo,
        f.stable,
        f.candidate,
        opts({
          ...f.proof,
          conflicts: [{ ...f.proof.conflicts[0], resolved: f.proof.conflicts[0].main }]
        })
      ),
    /RELEASE_BACKMERGE_CONFLICT_PROOF_MISMATCH/
  );
  assert.throws(
    () =>
      firstParentReleaseRange(
        f.repo,
        f.stable,
        f.candidate,
        opts({
          ...f.proof,
          conflicts: []
        })
      ),
    /RELEASE_BACKMERGE_PATH_CONFLICT/
  );
});

test('rejects moved stable tags, same-looking arbitrary sides, unequal wrapper trees and unapproved core paths', (t) => {
  for (const [flags, re] of [
    [{ alien: true }, /STABLE_TAG_NOT_IN_BOUNDED_FIRST_PARENT_HISTORY/],
    [{ wrongOuter: true }, /RELEASE_BACKMERGE_WRAPPER_MISMATCH/],
    [{ core: true }, /RELEASE_BACKMERGE_CONFLICT_PROOF_INVALID/],
    [{ extra: true }, /RELEASE_BACKMERGE_TREE_MISMATCH/],
    [{ twoBases: true }, /RELEASE_BACKMERGE_BASE_NOT_UNIQUE/]
  ]) {
    const f = fixture(t, flags);
    if (flags.wrongOuter) f.proof.conflicts[0].resolved = f.proof.conflicts[0].main;
    assert.throws(() => firstParentReleaseRange(f.repo, f.stable, f.candidate, opts(f.proof)), re);
  }
  const f = fixture(t);
  const moved = f.make(f.tree(f.stable), [f.stable], 'Different tag target with identical bytes');
  f.git('update-ref', stableRef, moved, f.stable);
  assert.throws(
    () => firstParentReleaseRange(f.repo, f.stable, f.candidate, opts(f.proof)),
    /RELEASE_BACKMERGE_REVIEW_BINDING_MISMATCH/
  );
  assert.throws(
    () =>
      firstParentReleaseRange(f.repo, f.git('rev-parse', stableRef), f.candidate, opts(f.proof)),
    /RELEASE_BACKMERGE_REVIEW_BINDING_MISMATCH/
  );
});

test('rejects two plausible wrapped back-merges of the same stable commit even when given the newer exact proof', (t) => {
  const f = fixture(t);
  const inner = f.make(f.tree(f.candidate), [f.candidate, f.stable], 'Second purported resolution');
  const outer = f.make(f.tree(inner), [f.candidate, inner], 'Second PR-style wrapper');
  const head = f.make(f.tree(outer), [outer], 'Later candidate');
  assert.throws(
    () =>
      firstParentReleaseRange(
        f.repo,
        f.stable,
        head,
        opts({
          ...f.proof,
          candidateSha: head,
          outer,
          inner,
          main: f.candidate
        })
      ),
    /STABLE_TAG_NOT_IN_BOUNDED_FIRST_PARENT_HISTORY/
  );
});

test('a candidate-owned or linked review cannot opt in; trusted review is a separate private file', (t) => {
  const f = fixture(t);
  const good = join(f.tmp, 'review.json');
  const inside = join(f.repo, 'review.json');
  const alias = join(f.tmp, 'alias.json');
  writeFileSync(good, JSON.stringify(f.proof), { mode: 0o600 });
  writeFileSync(inside, JSON.stringify(f.proof), { mode: 0o600 });
  symlinkSync(good, alias);
  const parsed = reviewedBackMergeArgs(f.repo, ['build', '--reviewed-backmerge', good]);
  assert.deepEqual(parsed, { args: ['build'], backMergeReview: f.proof });
  for (const path of [inside, alias])
    assert.throws(
      () => reviewedBackMergeArgs(f.repo, ['build', '--reviewed-backmerge', path]),
      /INVALID_RELEASE_BACKMERGE_REVIEW_INPUT/
    );
  chmodSync(good, 0o644);
  assert.throws(
    () => reviewedBackMergeArgs(f.repo, ['build', '--reviewed-backmerge', good]),
    /INVALID_RELEASE_BACKMERGE_REVIEW_INPUT/
  );
});
