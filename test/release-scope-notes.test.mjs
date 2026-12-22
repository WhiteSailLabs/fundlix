import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { releaseCounts, releaseNotes } from '../scripts/release-scope-notes.mjs';

const digest = (v) => createHash('sha256').update(v).digest('hex');
const sha = 'a'.repeat(64),
  rubric = 'b'.repeat(64);
const repoUrl = 'https://github.com/hpoenixf/fundlix';
const script = resolve('scripts/release-scope-notes.mjs');
function make(t, backMerge = false) {
  const scratch = resolve('test-output');
  mkdirSync(scratch, { recursive: true, mode: 0o700 });
  const repo = mkdtempSync(join(scratch, 'release-scope-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...a) =>
    execFileSync('git', a, {
      cwd: repo,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        LANG: 'C',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_ALLOW_PROTOCOL: ''
      }
    }).trim();
  const put = (p, s) => writeFileSync(join(repo, p), s);
  const commit = (s) => {
    git('add', '.');
    git('commit', '-qm', s);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Synthetic reviewer');
  git('config', 'user.email', 'fixture@example.invalid');
  put('package.json', '{"version":"1.4.1"}\n');
  let boundary = null,
    mainChange = null;
  if (backMerge) {
    commit('Shared fixture');
    git('switch', '-qc', 'stable-release');
    put('published.md', 'Fixture published content');
  }
  const previousSha = commit('Released fixture');
  git('tag', 'v1.4.1');
  if (backMerge) {
    git('switch', '-q', 'main');
    if (backMerge === 'different-tree') {
      put('main-only.md', 'Main-owned work between release and back-merge');
      mainChange = commit('Main-only scope (#604)');
    }
    git('merge', '--no-ff', '-qm', 'Back-merge release', 'stable-release');
    boundary = git('rev-parse', 'HEAD');
  }
  const paths = ['runtime.md', 'lookup.md', 'validation.md', 'configuration.md'];
  const changes = paths.map((p, i) => {
    put(p, 'synthetic change ' + i);
    return {
      path: p,
      commit: commit(
        i === 0
          ? 'New output (#601)'
          : i === 1
            ? 'Merge pull request #602 from fixture/work'
            : 'Direct fixture change ' + i
      ),
      assertion: 'Complete synthetic public case ' + i
    };
  });
  put('old.md', 'reverted material');
  const reverted = commit('Temporary behavior (#603)');
  rmSync(join(repo, 'old.md'));
  const undo = commit('Remove temporary behavior');
  put('package.json', '{"version":"1.4.2"}\n');
  const candidateSha = commit('Bump reviewed package version');
  const plan = {
    schema: 'fundlix-release-preflight-plan@2',
    version: '1.4.2',
    previousTag: 'v1.4.1',
    previousSha,
    candidateSha,
    candidateTree: git('rev-parse', 'HEAD^{tree}'),
    profile: { model: 'gpt-6.3-astra', maxRequestsPerVersion: 100, maxRequestsPerCase: 1 },
    cases: Array.from({ length: 10 }, (_, i) => ({
      caseId: 'fixture-case-' + i,
      group: i < 3 ? 'fixed' : i < 6 ? 'seeded' : 'change',
      caseVersion: '1',
      rubricVersion: '2',
      promptSha256: sha,
      rubricSha256: rubric,
      ...(i >= 6
        ? {
            change:
              i === 6 && mainChange
                ? {
                    path: 'main-only.md',
                    commit: mainChange,
                    assertion: 'Review concurrent main work'
                  }
                : changes[i - 6]
          }
        : {})
    }))
  };
  const planBytes = Buffer.from(JSON.stringify(plan)),
    identity = { version: plan.version, candidateSha, planSha256: digest(planBytes) };
  const issues = [427, 428, 429, 451, 452].map((number) => ({
    number,
    url: repoUrl + '/issues/' + number
  }));
  const makePr = (number, mergeCommit, links) => ({
    number,
    url: repoUrl + '/pull/' + number,
    merged: true,
    mergeCommit,
    links
  });
  const evidence = {
    schema: 'fundlix-release-notes-request@1',
    ...identity,
    roadmap: [427, 428, 429],
    issues,
    pulls: [
      makePr(601, changes[0].commit, [
        { issue: 451, relation: 'closes' },
        { issue: 452, relation: 'refs' }
      ]),
      makePr(602, changes[1].commit, []),
      makePr(603, reverted, []),
      ...(mainChange ? [makePr(604, mainChange, [])] : [])
    ],
    entries: [
      ...(mainChange
        ? [
            {
              commit: mainChange,
              pr: 604,
              category: 'Features',
              title: 'Retained main-only work',
              paths: ['main-only.md']
            }
          ]
        : []),
      ...changes.map((c, i) => ({
        commit: c.commit,
        pr: i < 2 ? 601 + i : null,
        category: ['Features', 'Fixes', 'Verification', 'Compatibility'][i],
        title: 'Fixture reviewed change ' + i,
        paths: [c.path]
      })),
      {
        commit: reverted,
        pr: 603,
        category: 'Not shipped',
        title: 'Reverted fixture work',
        paths: ['old.md']
      },
      {
        commit: undo,
        pr: null,
        category: 'Not shipped',
        title: 'Reversion stays outside features',
        paths: ['old.md']
      },
      {
        commit: candidateSha,
        pr: null,
        category: 'Verification',
        title: 'Package tag version reviewed',
        paths: ['package.json']
      }
    ],
    unverified: ['No provider or deployment attempted']
  };
  const rows = plan.cases.map((x) => ({
    caseId: x.caseId,
    runId: null,
    dispatch: 'not-sent',
    original: null,
    eval: { verdict: 'unscored', answerSha256: null, rubricSha256: null }
  }));
  for (const [i, verdict] of [
    [0, 'pass'],
    [1, 'fail']
  ]) {
    rows[i].runId = 'run-' + i;
    rows[i].dispatch = 'sent';
    rows[i].original = { runId: rows[i].runId, answerSha256: sha };
    rows[i].eval = { verdict, answerSha256: sha, rubricSha256: rubric };
  }
  rows[2].runId = 'run-2';
  rows[2].dispatch = 'unknown';
  rows[3].runId = 'run-3';
  rows[3].dispatch = 'sent';
  const report = { schema: 'fundlix-release-case-results@1', ...identity, rows };
  return { repo, plan, planBytes, evidence, report, put, git, commit, identity, boundary };
}

test('notes cover first-parent range and show closures, references, no link, direct change and excluded work', (t) => {
  const f = make(t),
    text = releaseNotes(f);
  assert.match(text, /^# Fundlix v1\.4\.2/m);
  assert.match(text, /## Features[\s\S]*Closes \[#451\][\s\S]*Refs \[#452\]/);
  assert.match(text, /## Fixes[\s\S]*PR \[#602\][\s\S]*No linked Issue/);
  assert.match(text, /## Compatibility[\s\S]*Direct commit/);
  assert.match(text, /## Deprecations\n\nNone recorded/);
  assert.match(text, /## Not shipped[\s\S]*Reverted fixture work/);
  assert.doesNotMatch(text.split('## Not shipped')[0], /Reverted fixture work/);
  assert.match(text, /## Not verified[\s\S]*No provider or deployment attempted/);
});

test('same-tree stable back-merge is not a notes entry and outside the PR scope', (t) => {
  const { repo, planBytes, evidence, boundary } = make(t, true);
  const notes = releaseNotes({ repo, planBytes, evidence });
  assert.ok(JSON.stringify(notes).includes('#601'));
  assert.equal(JSON.stringify(notes).includes(boundary), false);
  const extra = { ...evidence.entries[0], pr: null, commit: boundary };
  assert.throws(
    () =>
      releaseNotes({
        repo,
        planBytes,
        evidence: { ...evidence, entries: [...evidence.entries, extra] }
      }),
    /SCOPE_FIRST_PARENT_COVERAGE/
  );
  const pulls = [{ ...evidence.pulls[0], mergeCommit: boundary }, ...evidence.pulls.slice(1)];
  assert.throws(
    () => releaseNotes({ repo, planBytes, evidence: { ...evidence, pulls } }),
    /PR_STALE_OR_INVALID/
  );
});

test('notes require real concurrent-main PRs while omitting the clean unlike back-merge', (t) => {
  const { repo, planBytes, evidence, boundary } = make(t, 'different-tree');
  const notes = releaseNotes({ repo, planBytes, evidence });
  assert.match(notes, /Retained main-only work[\s\S]*PR \[#604\]/u);
  assert.ok(!notes.includes(boundary));
  const missing = { ...evidence, entries: evidence.entries.filter((r) => r.pr !== 604) };
  assert.throws(
    () => releaseNotes({ repo, planBytes, evidence: missing }),
    /SCOPE_FIRST_PARENT_COVERAGE/
  );
});

test('version, tree, stale PR, wrong PR links, missing/duplicate issues and unreviewed scope fail closed', (t) => {
  const f = make(t);
  for (const [change, error] of [
    [(b) => (b.version = '1.4.1'), /VERSION_OR_PLAN_MISMATCH/],
    [(b) => b.entries.pop(), /SCOPE_FIRST_PARENT_COVERAGE/],
    [(b) => (b.pulls[0].merged = false), /PR_STALE_OR_INVALID/],
    [(b) => (b.pulls[0].mergeCommit = f.plan.previousSha), /PR_STALE_OR_INVALID/],
    [(b) => b.pulls[0].links.push(b.pulls[0].links[0]), /PR_ISSUE_MISSING_OR_DUPLICATE/],
    [(b) => (b.issues = b.issues.filter((x) => x.number !== 451)), /PR_ISSUE_MISSING_OR_DUPLICATE/],
    [(b) => (b.issues[0].url = repoUrl + '/pull/427'), /ISSUE_REFERENCE_INVALID_OR_DUPLICATE/],
    [(b) => (b.entries[0].pr = null), /MISSING_OR_WRONG_MERGED_PR/],
    [(b) => (b.entries[0].category = 'Not shipped'), /CHANGE_CASE_OUTSIDE_REVIEWED_SCOPE/],
    [(b) => (b.entries[4].category = 'Features'), /REVERTED_OR_UNPROVED_SHIPPED_PATH/],
    [(b) => (b.entries[0].paths = ['lookup.md']), /SCOPE_PATH_NOT_IN_COMMIT/]
  ]) {
    const evidence = structuredClone(f.evidence);
    change(evidence);
    assert.throws(() => releaseNotes({ ...f, evidence }), error);
  }
  const planBytes = Buffer.from(JSON.stringify({ ...f.plan, candidateTree: '0'.repeat(40) }));
  assert.throws(
    () =>
      releaseNotes({ ...f, planBytes, evidence: { ...f.evidence, planSha256: digest(planBytes) } }),
    /FINAL_CANDIDATE_OR_VERSION_MISMATCH/
  );
  const laterBytes = Buffer.from(JSON.stringify({ ...f.plan, version: '1.4.3' }));
  assert.throws(
    () =>
      releaseNotes({
        ...f,
        planBytes: laterBytes,
        evidence: { ...f.evidence, version: '1.4.3', planSha256: digest(laterBytes) }
      }),
    /FINAL_CANDIDATE_OR_VERSION_MISMATCH/
  );
});

test('report counts sent, read back and passes separately; never imports previous-version budget or usage', (t) => {
  const f = make(t);
  assert.deepEqual(releaseCounts(f), {
    ...f.identity,
    planned: 10,
    sent: 3,
    originalAnswers: 2,
    evalPasses: 1,
    unknownSend: 1
  });
  for (const [change, error] of [
    [(b) => (b.version = '1.4.1'), /VERSION_OR_PLAN_MISMATCH/],
    [(b) => (b.previousBudget = 1), /VERSION_OR_PLAN_MISMATCH/],
    [(b) => b.rows.pop(), /REPORT_FROZEN_DENOMINATOR/],
    [(b) => (b.rows[1].runId = 'run-0'), /REPORT_CASE_OR_RUN/],
    [(b) => (b.rows[0].original.runId = 'other-run'), /ORIGINAL_RUN_MISMATCH/],
    [(b) => (b.rows[2].original = b.rows[0].original), /ORIGINAL_RUN_MISMATCH/],
    [(b) => (b.rows[2].eval = b.rows[0].eval), /EVAL_ORIGINAL_OR_RUBRIC_MISMATCH/],
    [(b) => (b.rows[0].eval.rubricSha256 = sha), /EVAL_ORIGINAL_OR_RUBRIC_MISMATCH/],
    [(b) => (b.rows[0].eval.answerSha256 = rubric), /EVAL_ORIGINAL_OR_RUBRIC_MISMATCH/],
    [(b) => (b.rows[0].tokens = 1), /REPORT_CASE_OR_RUN/]
  ]) {
    const report = structuredClone(f.report);
    change(report);
    assert.throws(() => releaseCounts({ ...f, report }), error);
  }
});

test('both commands run offline against frozen evidence and reject a changed plan', (t) => {
  const f = make(t);
  f.put('freeze.json', f.planBytes);
  f.put('scope.json', JSON.stringify(f.evidence));
  f.put('result.json', JSON.stringify(f.report));
  const cmd = (...args) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd: f.repo,
      encoding: 'utf8',
      env: { PATH: process.env.PATH }
    });
  const notes = cmd('notes', f.repo, 'freeze.json', 'scope.json');
  assert.equal(notes.status, 0, notes.stderr);
  assert.match(notes.stdout, /Fundlix v1\.4\.2/);
  const counts = cmd('report', 'freeze.json', 'result.json');
  assert.equal(counts.status, 0, counts.stderr);
  assert.equal(JSON.parse(counts.stdout).evalPasses, 1);
  f.put('freeze.json', Buffer.concat([f.planBytes, Buffer.from('\n')]));
  const changed = cmd('report', 'freeze.json', 'result.json');
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /VERSION_OR_PLAN_MISMATCH/);
  assert.equal(changed.stdout, '');
});

function upgradeFixture(t) {
  const f = make(t);
  const row = (status, detail, ...paths) => ({ status, detail, paths });
  f.evidence.schema = 'fundlix-release-notes-request@2';
  f.evidence.upgrade = {
    postgres: row('required', 'Apply the schema before starting the new worker', 'runtime.md'),
    runtime: row('unchanged', 'Keep the reviewed Node image', 'package.json'),
    config: row('optional', 'Enable the opt-in transport only when needed', 'configuration.md'),
    worker: row('unverified', 'Active run compatibility has not been tested'),
    rollback: row(
      'required',
      'Do not roll back directly. Restore a matching snapshot first',
      'runtime.md'
    )
  };
  return f;
}

test('offline verification reads the final publish request and preserves reviewed steps', (t) => {
  const f = upgradeFixture(t);
  const notes = releaseNotes(f);
  for (const text of [
    'Action required',
    'Unchanged',
    'Optional',
    'Unverified',
    'Do not roll back directly',
    f.identity.candidateSha + '/docs/upgrade-guide.md'
  ])
    assert.ok(notes.includes(text));
  const request = {
    publish: true,
    version: f.identity.version,
    candidateSha: f.identity.candidateSha,
    notes: 'Reviewed highlights\n\n' + notes.slice(notes.indexOf('## 自部署'))
  };
  mkdirSync(join(f.repo, '.github'));
  f.put('.github/release.json', JSON.stringify(request));
  f.put('plan.json', f.planBytes);
  f.put('scope.json', JSON.stringify(f.evidence));
  const run = () =>
    spawnSync(
      process.execPath,
      [
        script,
        'verify-upgrade',
        f.repo,
        ...['plan.json', 'scope.json', '.github/release.json'].map((p) => join(f.repo, p))
      ],
      { encoding: 'utf8' }
    );
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'UPGRADE_NOTES_MATCHED');
  f.put(
    '.github/release.json',
    JSON.stringify({ ...request, notes: request.notes.replace('Action required', 'Unchanged') })
  );
  assert.match(run().stderr, /UPGRADE_NOTES_MISSING_OR_CHANGED/);
  for (const changed of [
    { version: '2.0.0' },
    { candidateSha: 'b'.repeat(40) },
    { publish: false },
    { notes: null }
  ])
    assert.throws(
      () => releaseNotes({ ...f, request: { ...request, ...changed } }),
      /UPGRADE_REQUEST_MISMATCH/
    );
  for (const body of [
    'Highlights only',
    notes + notes,
    '- **回退条件 / Rollback** · Unchanged\n\n' + notes
  ])
    assert.throws(
      () => releaseNotes({ ...f, request: { ...request, notes: body } }),
      /UPGRADE_NOTES_MISSING_OR_CHANGED/
    );
});

test('upgrade review rejects missing, unsupported, reverted and unevidenced conclusions', (t) => {
  const f = upgradeFixture(t);
  const upgrade = f.evidence.upgrade;
  const check = (patch) =>
    releaseNotes({ ...f, evidence: { ...f.evidence, upgrade: { ...upgrade, runtime: patch } } });
  for (const paths of [[], ['old.md'], ['unknown.md']])
    assert.throws(() => check({ ...upgrade.runtime, paths }), /UPGRADE_EVIDENCE_MISMATCH_runtime/);
  assert.throws(
    () => check({ ...upgrade.runtime, status: 'safe' }),
    /INVALID_UPGRADE_REVIEW_runtime/
  );
  delete upgrade.worker;
  assert.throws(() => releaseNotes(f), /UPGRADE_REVIEW_INCOMPLETE/);
  delete f.evidence.upgrade;
  f.evidence.schema = 'fundlix-release-notes-request@1';
  assert.throws(() => releaseNotes({ ...f, request: {} }), /UPGRADE_REVIEW_REQUIRED/);
});
