// Freeze the release's reviewed case strata; historical @2 remains exactly 3+3+4. No model, publishing, or remote lookups.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const evalCommit = '5d5c7f2f83ba06f8aa537e71c360c398e110284a';
const defaultVersionBudget = 200;
const legacyImplicitVersionBudget = 100;
const evalPins = {
  'src/frozen-selection.mjs': 'b612150d0ae1cc02089e404cf3eb79c3bbccddec604791b9d91bb64108bc1ca2',
  'src/evaluate.mjs': '8b5ea348b81ecabe06ead5a8ae09aa2b9dba2ac7472637ec05cfa2b991ff3ae9'
};
// Three fixed fundamentals: same identity, exact original prompt and v2 rubric.
const fundamentals = [
  [
    'lantern-envelope',
    '1',
    '917ab6c107db999b1c5a4fb0223827ec5e83b55031d11e4382095e472b6f08bb',
    '1197b472fa8700bb49f013438a7a9a2b12d22ceee786b501e5246ec13b81581d'
  ],
  [
    'asof-stale',
    '1',
    '9a9dcbe686c290fcbd336487ccc3cec8cf0b242f3c1e692bc6c476e9b1b973fa',
    '6e43795055d71ea3b1762dbce6998e2b422aa564779a066a4606180c3fc79c90'
  ],
  [
    'missing-holdings',
    '1',
    '72df519693477ee8c70e6861f8d312b3317c64787b620cb1c597157eea5a1c7f',
    '2ec02ef2e545bc81c83c4f0ed70a5fe130b2e6ff95a04a89f84b7f1208e65c69'
  ]
];
const tierControls = [
  ['career-buffer', '1', '3f35ece74d06613e2beb6cbec4ec92dafd91704c954b40fc4ed21118da69e5c7', '0b3b25f216d821e4aed5cd233a26c52c635ed79233dee6899382149f7bd399c8'],
  ['allocation-drift', '1', '209e3d3b0ab9cbfa770cd664776ced6444536492efaca71813ee4838911b3dfb', '3d06b4a3e8f52bab14bd505b970b56178d63f06b7f17630c1fdea5db358a7d87'],
  ['corrected-source', '1', '0fbafc599b2e07d6c6828778f31c27d49380382902d1ee278cc73e7b253035ca', 'cbc825b73bf85ff602d6cb2a0530c1e0de94ad93992dad12918ddf12200a405c']
];
const tierSplits = { 10: [3, 3, 4], 20: [5, 5, 10], 30: [6, 6, 18] };
const fullRate = 10000, minimumRate = 9000;
const validRate = bps => Number.isInteger(bps) && bps >= minimumRate && bps <= fullRate;
const minimum = (n, bps) => Math.ceil(n * bps / fullRate);
export function validTierRule(rule) {
  return [10,20,30].includes(rule?.questionCount) && validRate(rule.minPassRateBps) &&
    rule.minQualified === minimum(rule.questionCount, rule.minPassRateBps);
}
const groupKeys = ['fixed', 'seeded', 'change'];
const legacyGroups = { fixed: 3, seeded: 3, change: 4 };
const selectionSchema = 'fundlix-eval-frozen-selection@1';

export function resolveCaseGroups(n) {
  require([10, 20, 30].includes(n), 'UNSUPPORTED_QUESTION_COUNT');
  const [fixed, seeded, change] = tierSplits[n];
  return { fixed, seeded, change };
}

// Matches pinned Eval selectionJson over these strictly defined JSON fields.
function canonicalSelection(value) {
  if (Array.isArray(value)) return value.map(canonicalSelection);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonicalSelection(value[k])])
    );
  return value;
}

function assertFrozenGroups(plan, groups) {
  const expected = Object.fromEntries(groupKeys.map((k) => [k, []]));
  const used = new Set();
  for (const c of plan.cases) {
    require(c &&
      typeof c.caseId === 'string' &&
      id.test(c.caseId) &&
      Object.hasOwn(expected, c.group) &&
      !used.has(c.caseId), 'UNVERIFIED_PLAN_SHAPE');
    expected[c.group].push(c.caseId);
    used.add(c.caseId);
  }
  require(groupKeys.every((k) => expected[k].length === groups[k]), 'UNVERIFIED_PLAN_SHAPE');
  const source = plan.selection;
  const sha256 = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
  require(shape(source, ['schema', 'seed', 'casebookSha256', 'rubricVersion', 'strata']) &&
    source.schema === selectionSchema &&
    source.rubricVersion === '2' &&
    typeof source.seed === 'string' &&
    /^[A-Za-z0-9._-]{1,128}$/.test(source.seed) &&
    sha256(source.casebookSha256) &&
    Array.isArray(source.strata) &&
    source.strata.length === 3, 'FROZEN_STRATA_MISMATCH');
  const pooled = new Set();
  for (const [i, key] of ['change', 'fixed', 'seeded'].entries()) {
    const name = key === 'change' ? 'changes' : key;
    const row = source.strata[i];
    require(shape(row, ['id', 'count', 'candidates', 'selected']) &&
      row.id === name &&
      row.count === groups[key] &&
      Array.isArray(row.candidates) &&
      Array.isArray(row.selected) &&
      row.candidates.length >= row.count &&
      row.candidates.length <= 200 &&
      (key === 'seeded' || row.candidates.length === row.count) &&
      row.candidates.every(
        (candidate, j) =>
          typeof candidate === 'string' &&
          id.test(candidate) &&
          !pooled.has(candidate) &&
          (j === 0 || row.candidates[j - 1] < candidate)
      ), 'FROZEN_STRATA_MISMATCH');
    row.candidates.forEach((x) => pooled.add(x));
    const rank = (x) => digest(JSON.stringify([selectionSchema, source.seed, name, x]));
    const picked = row.candidates
      .map((x) => [rank(x), x])
      .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
      .slice(0, row.count)
      .map(([, x]) => x)
      .sort();
    require(JSON.stringify(row.selected) === JSON.stringify(picked) &&
      JSON.stringify(picked) === JSON.stringify(expected[key].sort()), 'FROZEN_STRATA_MISMATCH');
  }
  require(sha256(plan.eval?.selectionSha256) &&
    plan.eval.selectionSha256 ===
      digest(json(canonicalSelection(source))), 'FROZEN_SELECTION_DIGEST_MISMATCH');
}

export function frozenTier(plan) {
  const legacy = plan?.schema === 'fundlix-release-preflight-plan@2';
  const n = legacy ? 10 : plan?.questionCount;
  require((legacy
    ? !['questionCount', 'minPassRateBps', 'minQualified', 'caseGroups'].some((k) =>
        Object.hasOwn(plan, k)
      )
    : plan?.schema === 'fundlix-release-preflight-plan@3' && validTierRule(plan)) &&
    [10, 20, 30].includes(n) &&
    plan.cases?.length === n, 'UNVERIFIED_PLAN_SHAPE');
  const groups = legacy ? legacyGroups : plan.caseGroups;
  if (!legacy) {
    require(Array.isArray(plan.cases) &&
      shape(groups, groupKeys) &&
      groupKeys.every((k) => Number.isSafeInteger(groups[k]) && groups[k] > 0) &&
      groupKeys.reduce((sum, k) => sum + groups[k], 0) === n, 'UNVERIFIED_PLAN_SHAPE');
    assertFrozenGroups(plan, groups);
  }
  return { planned: n, ...groups, minQualified: legacy ? 9 : plan.minQualified };
}
const rubricMode = 'single-line-optional-terminal-zh-period';
const stable = /^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/;
const hex = /^[a-f0-9]{40}$/;
const id = /^[a-z][a-z0-9-]{0,63}$/;
const digest = (b) => createHash('sha256').update(b).digest('hex');
const json = (v) => JSON.stringify(v, null, 2) + '\n';
const require = (condition, code) => {
  if (!condition) throw Error(code);
};
const shape = (v, fields) =>
  v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.keys(v).length === fields.length &&
  fields.every((k) => Object.hasOwn(v, k));

function read(path, maxBytes) {
  const st = statSync(path);
  require(st.isFile() && st.size <= maxBytes, 'INPUT_FILE_TOO_LARGE_OR_NOT_REGULAR');
  const b = readFileSync(path);
  require(b.length <= maxBytes, 'INPUT_FILE_TOO_LARGE_OR_NOT_REGULAR');
  return b;
}
const doc = (b) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(b));

// Only a trusted operator's protected file outside the candidate checkout can
// supply this review. A candidate-owned request, commit message or casebook
// cannot opt itself in. This checks file custody, not remote authorization.
function reviewedBackMergeArgs(repo, args) {
  const flag = '--reviewed-backmerge';
  if (args.at(-2) !== flag) return { args };
  require(!args.slice(0, -2).includes(flag), 'INVALID_RELEASE_BACKMERGE_REVIEW_INPUT');
  const file = args.at(-1);
  require(isAbsolute(file) && realpathSync(file) === file, 'INVALID_RELEASE_BACKMERGE_REVIEW_INPUT');
  const fromRepo = relative(realpathSync(repo), file);
  require(fromRepo === '..' || fromRepo.startsWith('..' + sep), 'INVALID_RELEASE_BACKMERGE_REVIEW_INPUT');
  const dir = statSync(dirname(file));
  const trusted = (st) => [0, process.geteuid?.()].includes(st.uid) && (st.mode & 0o077) === 0;
  require(dir.isDirectory() && trusted(dir), 'INVALID_RELEASE_BACKMERGE_REVIEW_INPUT');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    require(st.isFile() && trusted(st) && st.size <= 64 * 1024, 'INVALID_RELEASE_BACKMERGE_REVIEW_INPUT');
    const bytes = readFileSync(fd);
    require(bytes.length <= 64 * 1024, 'INVALID_RELEASE_BACKMERGE_REVIEW_INPUT');
    return { args: args.slice(0, -2), backMergeReview: doc(bytes) };
  } finally {
    closeSync(fd);
  }
}

function runLocalGit(repo, encoding, args) {
  return spawnSync('git', args, {
    cwd: repo,
    encoding,
    timeout: 5000,
    maxBuffer: 2 * 1024 * 1024,
    env: {
      PATH: process.env.PATH,
      LANG: 'C',
      GIT_ALLOW_PROTOCOL: '',
      GIT_NO_LAZY_FETCH: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null'
    }
  });
}

function gitOutput(repo, encoding, ...args) {
  const r = runLocalGit(repo, encoding, args);
  require(r.status === 0, 'LOCAL_GIT_EVIDENCE_NOT_AVAILABLE');
  return r.stdout;
}
const git = (repo, ...args) => gitOutput(repo, 'utf8', ...args);
const line = (v) => v.trim();
const paths = (repo, a, b) =>
  new Set(
    git(
      repo,
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--name-only',
      '-z',
      a,
      b,
      '--'
    )
      .split('\0')
      .filter(Boolean)
  );
const safePath = (v) =>
  typeof v === 'string' &&
  v.length <= 260 &&
  /^[a-zA-Z0-9._/-]+$/.test(v) &&
  v.split('/').every((x) => x && x !== '.' && x !== '..' && x !== '.git');
const versionRank = (s) => s.split('.').reduce((n, p) => n * 1000000000n + BigInt(p), 0n);
const boundedText = (v, n) =>
  typeof v === 'string' &&
  v === v.trim() &&
  v.length >= 8 &&
  v.length <= n &&
  !/[\r\n\u0000-\u001f]/u.test(v);

// Unlike the release-evidence path allowlist, this must see every committed
// path. Read canonical tree entries as NUL-delimited bytes, without checkout,
// rename heuristics, filters or writing Git objects.
function treeLeaves(repo, tree, malformed) {
  const bytes = gitOutput(repo, 'buffer', 'ls-tree', '-r', '-t', '-z', '--full-tree', tree);
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const leaves = new Map(),
    directories = new Set(),
    previous = new Map();
  let start = 0,
    count = 0;
  while (start < bytes.length) {
    const end = bytes.indexOf(0, start);
    const tab = bytes.indexOf(9, start);
    require(end > start &&
      tab > start &&
      tab < end &&
      end - tab <= 4097 &&
      ++count <= 16384, malformed);
    const entry = bytes.subarray(start, tab).toString('latin1');
    const match =
      /^(040000 tree|100644 blob|100755 blob|120000 blob|160000 commit) ([a-f0-9]{40})$/u.exec(
        entry
      );
    require(match && match[2] !== '0'.repeat(40), malformed);
    let path;
    try {
      path = decoder.decode(bytes.subarray(tab + 1, end));
    } catch {
      require(false, malformed);
    }
    require(!/[\u0000-\u001f\u007f\\]/u.test(path) &&
      path
        .split('/')
        .every((p) => p && p !== '.' && p !== '..' && p.toLowerCase() !== '.git'), malformed);
    const split = path.lastIndexOf('/');
    const parent = split < 0 ? '' : path.slice(0, split);
    const isTree = match[1] === '040000 tree';
    const key = Buffer.from(path.slice(split + 1) + (isTree ? '/' : ''));
    const last = previous.get(parent);
    require((!parent || directories.has(parent)) &&
      !leaves.has(path) &&
      !directories.has(path) &&
      (!last || Buffer.compare(last, key) < 0), malformed);
    previous.set(parent, key);
    if (isTree) directories.add(path);
    else leaves.set(path, entry);
    start = end + 1;
  }
  // Git normally tracks no empty directories. Reject an explicitly inserted
  // empty tree so equality of the selected leaves also proves tree structure.
  require([...directories].every((p) => previous.has(p)), malformed);
  return leaves;
}

// Only the public site builder and static presentation files can be reviewed
// conflicts. Runtime, dependencies, CI and publishing files never qualify.
const siteConflictPath = (path) =>
  safePath(path) &&
  (path === 'docs-site/build.mjs' ||
    /^docs-site\/public\/(?:[a-zA-Z0-9._-]+\/)*[a-zA-Z0-9._-]+\.(?:html|css|md)$/.test(path));
const regularBlob = (v) => typeof v === 'string' && /^100644 blob [a-f0-9]{40}$/.test(v);

// Only object bytes are inputs: no checkout, attributes, or configured merge
// drivers. Conflict, binary content, mode changes, unsupported Git and output
// limits cannot establish a clean resolution.
function verifyCleanTextMerge(repo, base, main, stable, actual) {
  if (![base, main, stable, actual].every(regularBlob)) return false;
  const oid = (entry) => entry.slice('100644 blob '.length);
  const result = runLocalGit(repo, null, [
    'merge-file', '--stdout', '--object-id', oid(main), oid(base), oid(stable)
  ]);
  if (result.status !== 0) return false;
  const resolved = gitOutput(repo, null, 'cat-file', 'blob', oid(actual));
  require(result.stdout.equals(resolved), 'RELEASE_BACKMERGE_TREE_MISMATCH');
  return true;
}

function verifyCleanBackMerge(repo, baseTree, mainTree, stableTree, actualTree, approvals = []) {
  const [base, main, stable, actual] = [baseTree, mainTree, stableTree, actualTree].map((tree) =>
    treeLeaves(repo, tree, 'RELEASE_BACKMERGE_TREE_INVALID')
  );
  const reviewed = new Map(approvals.map((row) => [row.path, row]));
  for (const path of new Set([...base.keys(), ...main.keys(), ...stable.keys(), ...actual.keys()])) {
    const b = base.get(path),
      m = main.get(path),
      s = stable.get(path),
      a = actual.get(path);
    if (m !== s && m !== b && s !== b) {
      const review = reviewed.get(path);
      if (!review && verifyCleanTextMerge(repo, b, m, s, a)) continue;
      require(review, 'RELEASE_BACKMERGE_PATH_CONFLICT');
      require(
        siteConflictPath(path) &&
          [b, m, s, a].every(regularBlob) &&
          review.base === b &&
          review.main === m &&
          review.stable === s &&
          review.resolved === a,
        'RELEASE_BACKMERGE_CONFLICT_PROOF_MISMATCH'
      );
      reviewed.delete(path);
      continue;
    }
    const expected = m === s ? m : m === b ? s : m;
    require(a === expected, 'RELEASE_BACKMERGE_TREE_MISMATCH');
  }
  require(reviewed.size === 0, 'RELEASE_BACKMERGE_UNUSED_CONFLICT_PROOF');
}

const decodeCommitRows = (text, code) =>
  text
    .replace(/\n$/u, '')
    .split('\n')
    .map((row) => {
      const parts = row.split('\t');
      const [sha, tree, parentList] = parts;
      const parents = parentList?.split(' ').filter(Boolean) ?? [];
      require(parts.length === 3 && hex.test(sha) && hex.test(tree) &&
        parents.every((parent) => hex.test(parent)), code);
      return { sha, tree, parents };
    });

function checkBackMergeReview(review, previousTag, prior, candidate) {
  require(
    shape(review, [
      'schema', 'stableRef', 'stableCommit', 'candidateSha', 'outer',
      'inner', 'main', 'mergeBase', 'pullRequest', 'conflicts'
    ]) &&
      review.schema === 'fundlix-reviewed-backmerge-anchor@1' &&
      typeof previousTag === 'string' &&
      previousTag.startsWith('v') &&
      stable.test(previousTag.slice(1)) &&
      review.stableRef === 'refs/tags/' + previousTag &&
      review.stableCommit === prior &&
      review.candidateSha === candidate &&
      [review.outer, review.inner, review.main, review.mergeBase].every((v) =>
        typeof v === 'string' && hex.test(v)
      ) &&
      Number.isSafeInteger(review.pullRequest) &&
      review.pullRequest > 0 &&
      Array.isArray(review.conflicts) &&
      review.conflicts.length <= 20,
    'RELEASE_BACKMERGE_REVIEW_BINDING_MISMATCH'
  );
  const names = new Set();
  for (const row of review.conflicts) {
    require(
      shape(row, ['path', 'base', 'main', 'stable', 'resolved']) &&
        siteConflictPath(row.path) &&
        !names.has(row.path) &&
        [row.base, row.main, row.stable, row.resolved].every(regularBlob),
      'RELEASE_BACKMERGE_CONFLICT_PROOF_INVALID'
    );
    names.add(row.path);
  }
}

// Both readers use the exact stable tag plus the same bounded first-parent
// attribution range. A content-identical release back-merge is a boundary,
// never a new release change. A differing back-merge must independently
// prove its exact tree; a side branch alone is not a release boundary.
function firstParentReleaseRange(repo, prior, candidate, { previousTag, backMergeReview } = {}) {
  const noBoundary = 'STABLE_TAG_NOT_IN_BOUNDED_FIRST_PARENT_HISTORY';
  require(hex.test(prior) && hex.test(candidate) && prior !== candidate, noBoundary);
  if (backMergeReview !== undefined) {
    checkBackMergeReview(backMergeReview, previousTag, prior, candidate);
    // Resolve the actual tag here as well: direct consumers of this shared
    // helper cannot supply a stale peeled SHA after a local ref move.
    require(line(git(repo, 'rev-parse', '--verify', backMergeReview.stableRef + '^{commit}')) === prior,
      'RELEASE_BACKMERGE_REVIEW_BINDING_MISMATCH');
  }
  const history = decodeCommitRows(
    git(repo, 'log', '--first-parent', '--max-count=4097', '--no-notes',
      '--no-show-signature', '--format=%H%x09%T%x09%P', candidate),
    noBoundary
  );
  require(history[0]?.sha === candidate && history.length <= 4097, noBoundary);
  const end = history.findIndex((row) => row.sha === prior);
  if (end > 0) {
    require(backMergeReview === undefined, 'RELEASE_BACKMERGE_UNUSED_REVIEW');
    return history.slice(0, end).map((row) => row.sha);
  }

  const candidates = history.map((row, index) => ({ ...row, index }))
    .filter(({ parents }) => parents.length === 2 && parents[0] !== prior);
  const direct = candidates.filter(({ parents }) => parents[1] === prior);
  let anchor;
  if (backMergeReview === undefined) {
    require(direct.length === 1 && direct[0].index > 0, noBoundary);
    anchor = direct[0];
  } else {
    // Exactly one PR-wrapper layer may carry a conflict-resolution merge.
    // An arbitrary branch/tip or a tree differing from that inner merge is
    // not a boundary. Scan all bounded second parents to reject alternatives.
    const sides = [...new Set(candidates.map((row) => row.parents[1]))];
    require(sides.length > 0, noBoundary);
    const sideCommits = new Map(decodeCommitRows(
      git(repo, 'log', '--no-walk=unsorted', '--no-notes', '--no-show-signature',
        '--format=%H%x09%T%x09%P', ...sides, '--'), noBoundary
    ).map((row) => [row.sha, row]));
    require(sideCommits.size === sides.length && sides.every((sha) => sideCommits.has(sha)), noBoundary);
    const wrapped = candidates.filter((outer) => {
      const inner = sideCommits.get(outer.parents[1]);
      return inner.parents.length === 2 && inner.parents[1] === prior;
    });
    require(direct.length === 0 && wrapped.length === 1 && wrapped[0].index > 0, noBoundary);
    anchor = wrapped[0];
    const inner = sideCommits.get(anchor.parents[1]);
    require(anchor.sha === backMergeReview.outer &&
      inner.sha === backMergeReview.inner &&
      anchor.parents[0] === backMergeReview.main &&
      inner.parents[0] === anchor.parents[0] &&
      anchor.tree === inner.tree, 'RELEASE_BACKMERGE_WRAPPER_MISMATCH');
  }
  const stableTree = line(git(repo, 'rev-parse', '--verify', prior + '^{tree}'));
  require(hex.test(stableTree), noBoundary);
  git(repo, 'merge-base', '--is-ancestor', prior, candidate);
  const newer = history.slice(0, anchor.index);
  if (backMergeReview === undefined && anchor.tree === stableTree) return newer.map((row) => row.sha);

  const main = history[anchor.index + 1];
  require(main?.sha === anchor.parents[0], noBoundary);
  const base = line(git(repo, 'merge-base', '--all', main.sha, prior));
  require(hex.test(base), 'RELEASE_BACKMERGE_BASE_NOT_UNIQUE');
  require(!backMergeReview || base === backMergeReview.mergeBase,
    'RELEASE_BACKMERGE_REVIEW_BINDING_MISMATCH');
  let from = history.findIndex((row, i) => i > anchor.index && row.sha === base);
  if (from === -1) {
    // A prior stable tag may itself have reached main via a real back-merge.
    // Admit only one exact second-parent match, never merely equivalent bytes.
    const earlier = history.flatMap((row, i) =>
      i > anchor.index &&
      row.parents.length === 2 &&
      row.parents[1] === base &&
      row.parents[0] !== base
        ? [i]
        : []
    );
    require(earlier.length === 1, 'RELEASE_BACKMERGE_BASE_NOT_ON_MAIN');
    from = earlier[0];
    const bridge = history[from],
      bridgeMain = history[from + 1];
    const commonTree = line(git(repo, 'rev-parse', '--verify', base + '^{tree}'));
    require(bridgeMain?.sha === bridge.parents[0] &&
      hex.test(commonTree) &&
      bridge.tree === commonTree, 'RELEASE_BACKMERGE_BASE_NOT_ON_MAIN');
    const bridgeBase = line(git(repo, 'merge-base', '--all', bridgeMain.sha, base));
    require(hex.test(bridgeBase), 'RELEASE_BACKMERGE_BASE_NOT_UNIQUE');
    const bridgeBaseTree = line(git(repo, 'rev-parse', '--verify', bridgeBase + '^{tree}'));
    require(hex.test(bridgeBaseTree), 'RELEASE_BACKMERGE_TREE_INVALID');
    verifyCleanBackMerge(repo, bridgeBaseTree, bridgeMain.tree, commonTree, bridge.tree);
  }
  const exactBaseTree = line(git(repo, 'rev-parse', '--verify', base + '^{tree}'));
  require(hex.test(exactBaseTree) && history[from].tree === exactBaseTree, 'RELEASE_BACKMERGE_BASE_NOT_ON_MAIN');
  verifyCleanBackMerge(repo, exactBaseTree, main.tree, stableTree, anchor.tree, backMergeReview?.conflicts);
  // Keep main's own commits after the common base, but never attribute a
  // case or a PR to the mechanical release anchor or the tag-side commits.
  return [...newer, ...history.slice(anchor.index + 1, from)].map((row) => row.sha);
}

export const releasePlanEvidence = Object.freeze({
  boundedText,
  digest,
  firstParentReleaseRange,
  reviewedBackMergeArgs,
  git,
  hex,
  id,
  paths,
  read,
  require,
  safePath,
  shape,
  stable
});

async function evalSelection(root) {
  // Authenticate the two files that constitute the selection module, not the
  // path label or caller-controlled checkout. Import only these verified
  // in-memory bytes; no other files from the Eval checkout are executed.
  const source = {};
  for (const [path, expected] of Object.entries(evalPins)) {
    const b = read(resolve(root, path), 32 * 1024);
    require(digest(b) === expected, 'EVAL_SELECTION_SOURCE_MISMATCH');
    source[path] = new TextDecoder('utf-8', { fatal: true }).decode(b);
  }
  const url = (s) => 'data:text/javascript;base64,' + Buffer.from(s).toString('base64');
  const importLine = "from './evaluate.mjs';",
    selection = source['src/frozen-selection.mjs'];
  require(selection.split(importLine).length === 2, 'EVAL_SELECTION_SOURCE_MISMATCH');
  return import(
    url(
      selection.replace(importLine, 'from ' + JSON.stringify(url(source['src/evaluate.mjs'])) + ';')
    )
  );
}

// Count only shipped paths from the actual first-parent changes. Model questions
// verify new behavior; test-file links identify deterministic evidence, not test results.
const testSource = /[.](?:mjs|cjs|js|mts|cts|ts|tsx|py|sh|go|rs|java|kt|rb)$/iu;
const testPath = (p) => testSource.test(p) &&
  !/(?:^|\/)(?:fixtures?|goldens?|snapshots?)(?:\/|$)/iu.test(p) &&
  (/(?:^|\/)(?:tests?|__tests__)\/|[.](?:test|spec)[.]|(?:^|\/)test_[^/]+[.]py$|_test[.](?:py|go)$/iu.test(p));
const productPath = (p) => /^(?:src|scripts|bin|migrations|deploy|packages)\//u.test(p) ||
  ['install.sh', 'compose.yaml', 'package.json', 'package-lock.json'].includes(p);
const manifests = new Set(['package.json', 'package-lock.json']);
const cliVersion = 'packages/cli/version.mjs';
const docOverlays = new Set(['README.md', 'README.zh-CN.md', 'docs/assets/module-map.svg',
  'docs/assets/module-map.zh-CN.svg', 'docs/module-status.json', 'docs/module-status.md',
  'docs/module-status.zh-CN.md']);

// Deployment metadata may only remove version fields from an otherwise exact
// manifest, or change the one known CLI version declaration. Extra code never
// inherits the exemption, even if it lives at the same path.
function entry(repo,ref,path) {
  const raw=git(repo,'ls-tree','-z',ref,'--',path);
  if (!raw) return null;
  const parts=raw.slice(0,-1).split('\t');
  return parts.length === 2 && parts[1] === path ? parts[0] : 'unsupported';
}
function metadataBetween(repo, before, after, path) {
  if (path !== cliVersion && !manifests.has(path)) return false;
  if (![before,after].every(rev=>regularBlob(entry(repo,rev,path)))) return false;
  if (path === cliVersion) {
    const declaration = /^export const version = '(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)';\n$/u;
    try {
      return [before, after].every((ref) => declaration.test(git(repo, 'show', ref + ':' + path)));
    } catch {
      return false;
    }
  }
  if (!manifests.has(path)) return false;
  const stripped = (rev) => {
    const pkg = JSON.parse(git(repo, 'show', rev + ':' + path));
    delete pkg.version;
    if (path === 'package-lock.json' && pkg.packages?.['']) delete pkg.packages[''].version;
    return JSON.stringify(pkg);
  };
  try { return stripped(before) === stripped(after); } catch { return false; }
}
const metadataOnly = (repo, commit, path) => metadataBetween(repo, commit + '^1', commit, path);

function approvedOverlay(repo,main,release,path,version,baseline) {
  if(metadataBetween(repo,main,release,path)) return true;
  if(!regularBlob(entry(repo,release,path))) return false;
  if(path === 'docs/handoffs/v'+version+'-release-preflight.md')
    return entry(repo,main,path) === null && !git(repo,'show',release+':'+path).includes('\0');
  if(!docOverlays.has(path) || !regularBlob(entry(repo,main,path))) return false;
  const a=git(repo,'show',main+':'+path), b=git(repo,'show',release+':'+path);
  if(path.startsWith('README')) {
    const prefix=path==='README.md' ? '**Reviewed version: v' : '**审阅版本: v';
    return a.includes(prefix+baseline+'**') && a.replace(prefix+baseline+'**',prefix+version+'**')===b;
  }
  const previous=doc(Buffer.from(git(repo,'show',main+':docs/module-status.json'))).reviewedSource;
  return typeof previous==='string' && hex.test(previous) &&
    a.replaceAll(baseline,version).replaceAll(previous,main)===b;
}

export function coverageHistory(repo, releases, version, baseline) {
  const out = [], seen = new Set();
  const versionAt = (commit) => {
    try { return JSON.parse(git(repo, 'show', commit + ':package.json')).version; }
    catch { return null; }
  };
  const add = (commit) => {
    if (!seen.has(commit)) {
      seen.add(commit);
      out.push(commit);
      require(out.length <= 4096, 'RELEASE_ROLLUP_HISTORY_LIMIT');
    }
  };
  for (const release of releases) {
    const actual = decodeCommitRows(git(repo, 'log', '--no-walk=unsorted', '--no-notes',
      '--no-show-signature', '--format=%H%x09%T%x09%P', release, '--'), 'RELEASE_ROLLUP_BAD_COMMIT')[0];
    require(actual.sha === release, 'RELEASE_ROLLUP_BAD_COMMIT');
    if (actual.parents.length !== 2) {
      add(release);
      continue;
    }
    const [previousRelease, main] = actual.parents;
    // This identifies our release-branch rollup by its real before/after
    // version states, not its editable message or a caller's branch label.
    // Normal PR merges and the previous stable back-merge are left untouched.
    if (versionAt(previousRelease) !== version || versionAt(main) !== baseline ||
        versionAt(release) !== version) {
      add(release);
      continue;
    }
    const base = line(git(repo, 'merge-base', '--all', previousRelease, main));
    require(hex.test(base), 'RELEASE_ROLLUP_AMBIGUOUS_BASE');
    const history = decodeCommitRows(git(repo, 'log', '--first-parent', '--max-count=4097',
      '--no-notes', '--no-show-signature', '--format=%H%x09%T%x09%P', main),
    'RELEASE_ROLLUP_BAD_MAIN_HISTORY');
    const stop = history.findIndex(({ sha }) => sha === base);
    require(history[0]?.sha === main && stop > 0, 'RELEASE_ROLLUP_BASE_NOT_ON_MAIN');
    for (const path of paths(repo, main, release)) {
      require(approvedOverlay(repo,main,release,path,version,baseline), 'RELEASE_ROLLUP_UNREVIEWED_RESIDUAL');
    }
    for (const { sha } of history.slice(0, stop)) add(sha);
  }
  return out;
}

const highRisk = p => /(?:^|[./_-])(?:auth|authn|authz|rbac|security|secrets?|permissions?|migrations?|authorization|authentication|credentials?|publisher|isolation)(?:[./_-]|$)/iu.test(p);
function policyFromRange(repo, before, after, net, risk, baseline, version) {
  require(['low','normal','high'].includes(risk), 'INVALID_RELEASE_RISK');
  const substantive = [...net].filter(p => !metadataBetween(repo,before,after,p));
  const riskBearing = p => !testPath(p) && (productPath(p) || !/\.md$/iu.test(p));
  const elevated = risk === 'high' || baseline.split('.')[0] !== version.split('.')[0] ||
    substantive.some(p => riskBearing(p) && highRisk(p));
  let docsOnly = risk === 'low' && !elevated && substantive.length <= 2 && substantive.every(p =>
    /\.md$/iu.test(p) && !productPath(p) && !p.startsWith('.github/') &&
    [before,after].every(ref=>{ const e=entry(repo,ref,p); return e===null || regularBlob(e); }));
  if(docsOnly && substantive.length) {
    const counts=git(repo,'diff','--no-ext-diff','--no-textconv','--numstat','--no-renames','-z',before,after,'--',...substantive)
      .split('\0').filter(Boolean).map(row=>/^(\d+)\t(\d+)\t([^\t]+)$/u.exec(row));
    docsOnly=counts.length===substantive.length && counts.every(row=>row && substantive.includes(row[3])) &&
      counts.reduce((sum,row)=>sum+Number(row[1])+Number(row[2]),0)<=80;
  }
  const floor = elevated ? 30 : risk === 'low' && docsOnly ? 10 : 20;
  return {policyVersion:'fundlix-release-risk@1',minimumQuestionCount:floor,questionCount:floor};
}
export function resolvePolicy(repo, tag, sha, risk = 'normal', explicitVersion) {
  require(isAbsolute(repo) && typeof tag === 'string' && tag.startsWith('v') && stable.test(tag.slice(1)) && hex.test(sha),'INVALID_RELEASE_SCOPE');
  const prev = line(git(repo,'rev-parse','--verify','refs/tags/'+tag+'^{commit}'));
  require(hex.test(prev) && sha !== prev && runLocalGit(repo,'utf8',['merge-base','--is-ancestor',prev,sha]).status===0 && line(git(repo,'rev-parse','--verify',sha+'^{commit}')) === sha,'INVALID_GIT_RANGE');
  const pkg = ref => doc(Buffer.from(git(repo,'show',ref+':package.json'))).version;
  const actualVersion = pkg(sha), version = explicitVersion ?? actualVersion;
  require(pkg(prev) === tag.slice(1) && typeof version === 'string' && stable.test(version) &&
    [tag.slice(1),version].includes(actualVersion),'VERSION_BASELINE_MISMATCH');
  return policyFromRange(repo,prev,sha,paths(repo,prev,sha),risk,tag.slice(1),version);
}
function coverageFor(repo, history, net, changes, evidence, candidate) {
  require(Array.isArray(evidence) && evidence.length <= 1024, 'INVALID_COVERAGE_EVIDENCE');
  const historySet = new Set(history), provided = new Map();
  for (const e of evidence) {
    require(shape(e, ['commit', 'path', 'testPath']) && historySet.has(e.commit) &&
      safePath(e.path) && net.has(e.path) && safePath(e.testPath) && testPath(e.testPath) &&
      line(git(repo, 'cat-file', '-t', candidate + ':' + e.testPath)) === 'blob',
    'INVALID_COVERAGE_EVIDENCE');
    const rows = provided.get(e.commit) ?? [];
    require(!rows.some((r) => r.path === e.path && r.testPath === e.testPath), 'DUPLICATE_COVERAGE_EVIDENCE');
    rows.push(e);
    provided.set(e.commit, rows);
  }
  const rows = [];
  for (const commit of history) {
    const actual = paths(repo, commit + '^1', commit);
    const shipped = [...actual].filter((p) => net.has(p));
    const tests = shipped.filter(testPath);
    const evidenceRows = provided.get(commit) ?? [];
    require(evidenceRows.every((e) => actual.has(e.path)), 'COVERAGE_PATH_NOT_IN_COMMIT');
    const caseIds = changes.filter((c) => c.commit === commit).map((c) => c.caseId).sort();
    const surfaced = shipped.filter((p) => productPath(p) && !testPath(p) && !metadataOnly(repo, commit, p));

    if (!(surfaced.length || caseIds.length || evidenceRows.length)) continue;
    const testPaths = [...new Set([...tests, ...evidenceRows.map((e) => e.testPath)])].sort();
    require(caseIds.length || testPaths.length, 'SHIPPED_CHANGE_WITHOUT_CASE_OR_TEST');
    const subject = line(git(repo, 'show', '-s', '--format=%s', commit));
    const pr = /^Merge pull request #(\d+)\b/u.exec(subject)?.[1] ?? /\(#(\d+)\)$/u.exec(subject)?.[1];
    rows.push({ commit, pr: pr ? Number(pr) : null, paths: [...new Set([...surfaced,
      ...changes.filter((c) => c.commit === commit).map((c) => c.path), ...evidenceRows.map((e) => e.path)])].sort(),
    caseIds, testPaths });
  }
  return rows;
}

export async function buildPlan({ repo, evalRoot, request, casebookBytes, backMergeReview }) {
  const fields = ['schema', 'version', 'previousTag', 'candidateSha',
    'poolVersion', 'seed', 'poolCaseIds', 'changes'];
  const tiered = request?.schema === 'fundlix-release-preflight-request@3';
  const optional = ['maxRequestsPerVersion', ...(tiered ? ['questionCount', 'coverageEvidence','minPassRateBps','releaseRisk'] : [])];
  require((tiered || request?.schema === 'fundlix-release-preflight-request@2') &&
    shape(request, [...fields, ...optional.filter((k) => Object.hasOwn(request, k))]), 'INVALID_PLAN_REQUEST');
  const n = tiered ? (Object.hasOwn(request, 'questionCount') ? request.questionCount : 20) : 10;
  require([10, 20, 30].includes(n), 'UNSUPPORTED_QUESTION_COUNT');
  const rate = Object.hasOwn(request,'minPassRateBps') ? request.minPassRateBps : minimumRate;
  require(validRate(rate), 'INVALID_MIN_PASS_RATE_BPS');
  const { fixed: fixedCount, seeded: randomCount, change: changeCount } =
    tiered ? resolveCaseGroups(n) : legacyGroups;
  const controls = [...fundamentals, ...tierControls].slice(0, fixedCount);
  const basics = controls.map(([caseId]) => caseId);
  const { version, previousTag, candidateSha, poolVersion, seed, poolCaseIds, changes,
    maxRequestsPerVersion = defaultVersionBudget } = request;
  // The managed Stage registration must independently match this frozen budget.
  require(Number.isSafeInteger(maxRequestsPerVersion) && maxRequestsPerVersion >= n,
    'INVALID_PLAN_REQUEST_LIMIT');
  require(typeof version === 'string' &&
    stable.test(version) &&
    typeof previousTag === 'string' &&
    previousTag.startsWith('v') &&
    stable.test(previousTag.slice(1)) &&
    versionRank(version) > versionRank(previousTag.slice(1)), 'VERSION_BASELINE_MISMATCH');
  require(typeof candidateSha === 'string' && hex.test(candidateSha), 'INVALID_CANDIDATE');
  require(typeof poolVersion === 'string' &&
    /^[A-Za-z0-9._-]{1,64}$/.test(poolVersion) &&
    typeof seed === 'string' &&
    /^[A-Za-z0-9._-]{1,128}$/.test(seed), 'INVALID_POOL_OR_SEED');
  require(Array.isArray(poolCaseIds) &&
    poolCaseIds.length >= randomCount &&
    poolCaseIds.length <= 200 - changeCount - fixedCount &&
    poolCaseIds.every((x) => typeof x === 'string' && id.test(x)) &&
    new Set(poolCaseIds).size === poolCaseIds.length, 'INVALID_SEEDED_POOL');
  require(Array.isArray(changes) &&
    changes.length === changeCount &&
    changes.every(
      (x) =>
        shape(x, ['caseId', 'commit', 'path', 'assertion']) &&
        typeof x.caseId === 'string' &&
        id.test(x.caseId) &&
        typeof x.commit === 'string' &&
        hex.test(x.commit) &&
        safePath(x.path) &&
        boundedText(x.assertion, 320)
    ), tiered ? 'INVALID_CHANGE_CASES' : 'INVALID_FOUR_CHANGE_CASES');
  const declared = [...basics, ...poolCaseIds, ...changes.map((x) => x.caseId)];
  require(new Set(declared).size === declared.length, 'OVERLAPPING_OR_DUPLICATE_CASE_IDS');

  const priorSha = line(
    git(repo, 'rev-parse', '--verify', 'refs/tags/' + previousTag + '^{commit}')
  );
  const actual = line(git(repo, 'rev-parse', '--verify', candidateSha + '^{commit}'));
  require(actual === candidateSha &&
    hex.test(priorSha) &&
    priorSha !== actual, 'INVALID_GIT_RANGE');
  const releaseHistory = firstParentReleaseRange(repo, priorSha, actual, {
    previousTag, backMergeReview
  });
  const history = tiered ? coverageHistory(repo, releaseHistory, version, previousTag.slice(1)) : releaseHistory;
  const baselinePackage = doc(Buffer.from(git(repo, 'show', priorSha + ':package.json')));
  const candidatePackage = doc(Buffer.from(git(repo, 'show', actual + ':package.json')));
  require(baselinePackage.version === previousTag.slice(1) &&
    [baselinePackage.version, version].includes(
      candidatePackage.version
    ), 'PACKAGE_VERSION_DOES_NOT_MATCH_BASELINE_OR_REQUEST');
  const firstParent = new Set(history),
    net = paths(repo, priorSha, actual),
    pathCache = new Map();
  for (const c of changes) {
    require(firstParent.has(c.commit), 'CHANGE_COMMIT_NOT_IN_FIRST_PARENT_RANGE');
    if (!pathCache.has(c.commit)) pathCache.set(c.commit, paths(repo, c.commit + '^1', c.commit));
    require(net.has(c.path) &&
      pathCache.get(c.commit).has(c.path), 'CHANGE_PATH_NOT_IN_COMMIT_AND_NET_DIFF');
  }

  if (tiered) {
    const assessed = Object.hasOwn(request,'releaseRisk') ? request.releaseRisk : 'normal';
    const { minimumQuestionCount: floor } = policyFromRange(repo, priorSha, actual, net, assessed, previousTag.slice(1), version);
    require(n >= floor, floor === 30 ? 'HIGH_RISK_REQUIRES_THIRTY' : 'TINY_SCOPE_REQUIRED_FOR_TEN');
  }
  const changeCoverage = tiered ? coverageFor(repo, history, net, changes,
    Object.hasOwn(request, 'coverageEvidence') ? request.coverageEvidence : [], actual) : null;
  const book = doc(casebookBytes),
    { freezeSelection, selectionJson } = await evalSelection(evalRoot);
  require(Array.isArray(book?.cases) &&
    book.cases.length <= 200 &&
    book.cases.every(
      (c) => c?.rubric?.version === '2' && c.rubric.lineMatch === rubricMode
    ), 'EXPECTED_TERMINAL_PERIOD_RUBRIC_V2');
  const cases = new Map(book.cases.map((c) => [c.id, c]));
  require(declared.every((x) => cases.has(x)), 'CASE_NOT_IN_VERSIONED_BOOK');
  for (const [caseId, version, promptHash, rubricHash] of controls) {
    const c = cases.get(caseId);
    require(c.version === version &&
      digest(c.prompt) === promptHash &&
      digest(selectionJson(c.rubric)) === rubricHash, 'FIXED_FUNDAMENTAL_CONTENT_CHANGED');
  }

  // Reuse Eval's deterministic selector for all three strata. Full-sized
  // basics and change strata retain every prescribed case; only the bank is drawn.
  const strata = {
    schema: 'fundlix-eval-strata@1',
    strata: [
      { id: 'fixed', count: fixedCount, candidates: basics },
      { id: 'seeded', count: randomCount, candidates: poolCaseIds },
      { id: 'changes', count: changeCount, candidates: changes.map((x) => x.caseId) }
    ]
  };
  const selection = freezeSelection(book, strata, seed),
    selected = selection.strata.find((s) => s.id === 'seeded').selected,
    frozen = selectionJson(selection);
  const row = (caseId, group) => {
    const c = cases.get(caseId);
    return {
      caseId,
      group,
      caseVersion: c.version,
      rubricVersion: c.rubric.version,
      promptSha256: digest(c.prompt),
      rubricSha256: digest(selectionJson(c.rubric))
    };
  };
  const plan = {
    schema: tiered ? 'fundlix-release-preflight-plan@3' : 'fundlix-release-preflight-plan@2',
    ...(tiered ? { questionCount:n, minPassRateBps:rate, minQualified:minimum(n,rate), caseGroups:{fixed:fixedCount,seeded:randomCount,change:changeCount}, changeCoverage } : {}),
    version,
    previousTag,
    previousSha: priorSha,
    candidateSha,
    candidateTree: line(git(repo, 'rev-parse', actual + '^{tree}')),
    profile: {
      model: 'gpt-6.3-astra',
      maxRequestsPerCase: 1,
      maxRequestsPerVersion,
      defaultRubric: rubricMode
    },
    eval: {
      sourceCommit: evalCommit,
      casebookSha256: digest(casebookBytes),
      poolVersion,
      selectionSha256: digest(frozen)
    },
    cases: [
      ...basics.map((x) => row(x, 'fixed')),
      ...selected.map((x) => row(x, 'seeded')),
      ...[...changes]
        .sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0))
        .map(({ caseId, ...change }) => ({ ...row(caseId, 'change'), change }))
    ],
    selection
  };
  require(plan.cases.length === n &&
    new Set(plan.cases.map((x) => x.caseId)).size === n, 'INVALID_FINAL_CASE_COUNT');
  if (tiered) {
    const normalized = plan.cases.map((r) => cases.get(r.caseId).prompt.normalize('NFKC').trim().replace(/\s+/gu, ' '));
    require(new Set(normalized).size === n, 'DUPLICATE_SELECTED_PROMPT');
  }
  return plan;
}

// Projection only: the verified plan owns membership and order, never the bank's
// order. Only its exact v2 source case objects are copied, with no rubric edit.
export async function prepareNative(
  plan,
  casebookBytes,
  evalRoot,
  batch,
  runPrefix,
  { sourceType = 'operator-capture' } = {}
) {
  require(['operator-capture', 'synthetic-fixture'].includes(
    sourceType
  ), 'NATIVE_SOURCE_TYPE_INVALID');
  if (plan.schema === 'fundlix-release-preflight-plan@3') frozenTier(plan);
  require(digest(casebookBytes) === plan.eval.casebookSha256, 'NATIVE_SOURCE_BANK_MISMATCH');
  require(/^[a-z0-9][a-z0-9-]{0,61}$/.test(runPrefix), 'NATIVE_RUN_PREFIX_INVALID');
  const source = doc(casebookBytes),
    { selectionJson } = await evalSelection(evalRoot);
  const lookup = new Map(source.cases.map((c) => [c.id, c]));
  const manifest = {
    schema: 'fundlix-cli-report-manifest@1',
    sourceType,
    cases: []
  };
  const book = { schema: source.schema, cases: [] },
    tasks = [];
  for (const row of plan.cases) {
    const item = lookup.get(row.caseId);
    require(item &&
      /^[1-9][0-9]{0,39}$/.test(item.version) &&
      item.version === row.caseVersion &&
      item.rubric.version === row.rubricVersion &&
      digest(item.prompt) === row.promptSha256 &&
      digest(selectionJson(item.rubric)) === row.rubricSha256, 'NATIVE_CASE_FINGERPRINT_MISMATCH');
    const task = {
      caseId: row.caseId,
      runId: runPrefix + '-' + row.caseId,
      promptSha256: row.promptSha256,
      questionFile: 'questions/' + row.caseId + '.txt',
      reportFile: 'reports/' + row.caseId + '.report.json',
      action: 'submit'
    };
    book.cases.push(item);
    tasks.push(task);
    manifest.cases.push({
      caseId: row.caseId,
      caseVersion: row.caseVersion,
      rubricVersion: row.rubricVersion,
      promptSha256: task.promptSha256,
      runId: task.runId,
      report: null
    });
  }
  const projected = json(book),
    casebookSha256 = digest(projected);
  require(resolve(batch) === batch &&
    realpathSync(dirname(batch)) === dirname(batch), 'NATIVE_BATCH_PATH_INVALID');
  const write = (file, data) => writeFileSync(join(batch, file), data, { flag: 'wx', mode: 0o600 });
  // A fresh owner-only directory prevents rebinding a previous batch. Publish
  // the manifest last so a partial write cannot be mistaken for a ready handoff.
  mkdirSync(batch, { mode: 0o700 });
  for (const path of ['questions', 'reports']) mkdirSync(join(batch, path), { mode: 0o700 });
  write('release-casebook.json', projected);
  for (const [i, task] of tasks.entries()) write(task.questionFile, book.cases[i].prompt);
  write('tasks.json', json({ casebookSha256, tasks }));
  write('manifest.json', json(manifest));
  return casebookSha256;
}

export function verifyFrozenPlanBytes(plan, bytes) {
  const expected = Buffer.from(json(plan));
  require(Buffer.isBuffer(bytes) && bytes.equals(expected), 'FROZEN_PLAN_MISMATCH');
  if (plan.schema === 'fundlix-release-preflight-plan@3') frozenTier(plan);
  return digest(expected);
}

export async function verifyPlan(input, bytes) {
  const { request } = input;
  // Historical requests omitted the old default. Use it only to reproduce a
  // previously frozen 100 plan, then still check every canonical byte. Never
  // infer a new/arbitrary cap from a frozen file or override an explicit request.
  const legacy = request?.schema === 'fundlix-release-preflight-request@2' &&
    !Object.hasOwn(request, 'maxRequestsPerVersion') &&
    doc(bytes)?.profile?.maxRequestsPerVersion === legacyImplicitVersionBudget;
  const plan = await buildPlan(legacy
    ? { ...input, request: { ...request, maxRequestsPerVersion: legacyImplicitVersionBudget } }
    : input);
  return { plan, planSha256: verifyFrozenPlanBytes(plan, bytes) };
}

async function main(cli) {
  if (cli[0] === 'resolve-case-groups') {
    require(cli.length === 2 && /^(10|20|30)$/u.test(cli[1]), 'USAGE');
    process.stdout.write(json(resolveCaseGroups(Number(cli[1]))));
    return;
  }
  if (cli[0] === 'resolve-policy') {
    require(cli.length === 5 || cli.length === 6, 'USAGE');
    process.stdout.write(json(resolvePolicy(...cli.slice(1)))); return;
  }
  const { args, backMergeReview } = reviewedBackMergeArgs(cli[1], cli);
  const [
  action,
  repo,
  evalRoot,
  requestPath,
  casebookPath,
  planPath,
  batch,
  prefix,
  ...extra
  ] = args;
  require(['build', 'verify', 'prepare-native'].includes(action) &&
    [repo, evalRoot, requestPath, casebookPath].every((p) => p && isAbsolute(p)) &&
    !extra.length &&
    (action === 'build' ? planPath === undefined : planPath && isAbsolute(planPath)) &&
    (action === 'prepare-native'
      ? batch && isAbsolute(batch) && typeof prefix === 'string'
      : batch === undefined), 'USAGE');
  const casebookBytes = read(casebookPath, 2 * 1024 * 1024);
  const inputs = {
    repo,
    evalRoot,
    request: doc(read(requestPath, 64 * 1024)),
    casebookBytes,
    backMergeReview
  };
  if (action === 'build') {
    process.stdout.write(json(await buildPlan(inputs)));
    return;
  }
  const { plan, planSha256 } = await verifyPlan(inputs, read(planPath, 256 * 1024));
  const verified = { valid: true, planSha256, planned: plan.cases.length };
  if (action === 'prepare-native') {
    const casebookSha256 = await prepareNative(plan, casebookBytes, evalRoot, batch, prefix);
    process.stdout.write(json({ ...verified, casebookSha256 }));
    return;
  }
  process.stdout.write(json(verified));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => {
    const code =
      typeof e?.message === 'string' && /^[A-Z_]+$/.test(e.message)
        ? e.message
        : e?.code === 'EEXIST'
          ? 'NATIVE_BATCH_MUST_BE_NEW'
          : 'INVALID_OR_UNVERIFIED_PLAN';
    process.stderr.write('Fundlix release preflight: ' + code + '\n');
    process.exitCode = 1;
  });
}
