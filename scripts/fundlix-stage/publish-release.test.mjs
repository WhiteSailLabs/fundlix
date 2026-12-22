import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  reconcile,
  approvalFingerprint,
  publicationInputs,
} from "./publish-release.mjs";

const repo = "test-owner/test-project",
  repositoryId = 31001;
const candidate = "1".repeat(40),
  publication = "2".repeat(40),
  merge = "3".repeat(40);
const version = "4.7.8";
const hash = (b) => createHash("sha256").update(b).digest("hex");
const tgz = Buffer.from("example archive bytes, not a real package");
const sha256 = hash(tgz);
const sidecar = Buffer.from(sha256 + "  fundlix-linux-x64.tar.gz\n");
const review = JSON.stringify({
  publish: false,
  version,
  notes: "Actual authorized review summary",
  candidateSha: candidate,
  deploymentAsset: { artifactId: 10, sha256 },
});
const json = (v) => JSON.stringify(v, null, 2) + "\n";
const paths = [".github/release.json", "README.md", "README.zh-CN.md"];
const rows = (first, second, third, targetRepo = repo) =>
  [first, second, third]
    .map(
      (v) =>
        "- **[v" +
        v +
        "](https://github.com/" +
        targetRepo +
        "/releases/tag/v" +
        v +
        ") · change.** [Details](CHANGELOG.md)",
    )
    .join("\n");
const readme = (i, block) =>
  "# Example\n\n" +
  ["**Three recent GitHub releases**", "**最近三个 GitHub 正式发布**"][i] +
  "\n\n" +
  block +
  "\n\nEnd.\n";
const readmes = [0, 1].map((i) => readme(i, rows(version, "4.7.7", "4.7.6")));
const stageBinding = {
  planSha256: "6".repeat(64),
  observerRevision: "7".repeat(40),
  resultSha256: "8".repeat(64),
  policyId: "public-eval-release-v1",
};
const args = { repo, repositoryId, review, readmes, stageBinding };
const approval = approvalFingerprint(args);

function fake(initial = {}, input = args) {
  const { repo, repositoryId, review, readmes } = input;
  const owner = repo.split("/")[0],
    version = JSON.parse(review).version;
  const tag = "v" + version,
    base = "release/" + version,
    headBranch = "publish-intent/" + version;
  const predecessors = [1, 2, 3].map((i) =>
    version.replace(/\d+$/, (n) => Number(n) - i),
  );
  const originalReadmes = [0, 1].map((i) => readme(i, rows(...predecessors, repo)));
  const fullRepo = {
    id: repositoryId,
    owner: { login: owner },
    full_name: repo,
    private: false,
  };
  const artifact = {
    id: 10,
    expired: false,
    digest: "sha256:" + "5".repeat(64),
    size_in_bytes: 4096,
    name: "fundlix-release-linux-x64-" + candidate,
    workflow_run: {
      id: 11,
      repository_id: repositoryId,
      head_repository_id: repositoryId,
      head_branch: base,
      head_sha: candidate,
    },
  };
  const pkgRun = {
    id: 11,
    workflow_id: 12,
    status: "completed",
    conclusion: "success",
    event: "push",
    head_branch: base,
    head_sha: candidate,
    repository: fullRepo,
    head_repository: fullRepo,
  };
  const state = {
    releaseHead: candidate,
    tagHead: null,
    intentHead: null,
    open: false,
    pub: false,
    merged: false,
    mergeable: true,
    blocked: false,
    owner: true,
    run: null,
    unrelated: false,
    uploads: [],
    observedWrites: [],
    ...initial,
  };
  const pr = () => ({
    number: 4,
    user: { login: owner },
    state: state.merged ? "closed" : "open",
    draft: false,
    merged: state.merged,
    merged_by: state.merged ? { login: owner } : null,
    merge_commit_sha: state.merged ? merge : null,
    mergeable: state.mergeable,
    mergeable_state: state.mergeable ? "clean" : "blocked",
    head: { ref: headBranch, sha: publication, repo: fullRepo },
    base: { ref: base, repo: fullRepo },
  });
  function api(uri, options) {
    const path = uri.replace("repos/" + repo + "/", "");
    const { method = "GET", body } = options;
    if (method !== "GET") state.observedWrites.push([method, path]);
    if (uri === "repos/" + repo) return fullRepo;
    if (path === "user")
      return {
        login: state.owner ? owner : "bot",
        type: state.owner ? "User" : "Bot",
      };
    if (path.startsWith("git/ref/")) {
      const target = path.replace("git/ref/", "");
      const sha = {
        ["heads/" + base]: state.releaseHead,
        ["heads/" + headBranch]: state.intentHead,
        ["tags/" + tag]: state.tagHead,
      }[target];
      return sha
        ? { ref: "refs/" + target, object: { type: "commit", sha } }
        : null;
    }
    if (path === "releases/latest") return { tag_name: "v" + predecessors[0] };
    if (path === "releases/tags/" + tag)
      return state.pub
        ? {
            tag_name: tag,
            name: tag,
            body: JSON.parse(review).notes,
            draft: false,
            prerelease: false,
            published_at: "2026-12-20T00:00:00Z",
            id: 7,
          }
        : null;
    if (path === "releases/7/assets?per_page=3")
      return [
        ["fundlix-linux-x64.tar.gz", tgz],
        ["SHA256SUMS", sidecar],
      ].map(([name, bytes]) => ({
        name,
        state: "uploaded",
        size: bytes.length,
        digest: "sha256:" + hash(bytes),
        browser_download_url:
          "https://github.com/" +
          repo +
          "/releases/download/" +
          tag +
          "/" +
          name,
      }));
    if (path.startsWith("contents/")) {
      const [f, sha] = path.replace("contents/", "").split("?ref="),
        index = paths.indexOf(f);
      const contents =
        f === "package.json"
          ? json({ version })
          : f === "package-lock.json"
            ? json({ version, packages: { "": { version } } })
            : sha === candidate
              ? index === 0
                ? json(
                    state.oldIntent || {
                      publish: true,
                      version: predecessors[0],
                    },
                  )
                : originalReadmes[index - 1]
              : index === 0
                ? json({ ...JSON.parse(review), publish: true })
                : readmes[index - 1];
      return {
        type: "file",
        encoding: "base64",
        content: Buffer.from(contents).toString("base64"),
      };
    }
    if (path.startsWith("commits/")) {
      const sha = path.split("/")[1];
      return {
        sha,
        parents: [{ sha: state.wrongParent ? "9".repeat(40) : candidate }],
      };
    }
    if (path.startsWith("compare/"))
      return {
        merge_base_commit: { sha: candidate },
        files: [...paths, ...(state.extra ? ["src/changed.mts"] : [])].map(
          (filename) => ({ filename, status: "modified" }),
        ),
      };
    if (path.startsWith("pulls?state=all"))
      return state.open || state.merged ? [pr()] : [];
    if (path.startsWith("pulls?state=open"))
      return state.unrelated ? [{ number: 99 }] : state.open ? [pr()] : [];
    if (path === "pulls/4") return pr();
    if (path === "actions/artifacts/10")
      return { ...artifact, expired: state.expired ?? false };
    if (path === "actions/workflows/quickstart.yml")
      return { path: ".github/workflows/quickstart.yml", id: 12 };
    if (path === "actions/runs/11") return pkgRun;
    if (path === "actions/workflows/release.yml")
      return { path: ".github/workflows/release.yml", id: 13 };
    if (path.startsWith("actions/workflows/13/runs?"))
      return { workflow_runs: state.run ? [state.run] : [] };
    if (path === "actions/runs/14")
      return {
        id: 14,
        workflow_id: 13,
        path: ".github/workflows/release.yml",
        event: "push",
        head_branch: base,
        head_sha: merge,
        repository: fullRepo,
        head_repository: fullRepo,
        ...state.run,
      };
    if (path === "actions/runs/14/rerun") {
      state.run = { id: 14, status: "queued", run_attempt: 2 };
      return null;
    }
    if (path === "git/refs") {
      assert.deepEqual(body, {
        ref: "refs/heads/" + headBranch,
        sha: candidate,
      });
      state.intentHead = candidate;
      return null;
    }
    if (path === "graphql") {
      assert.equal(body.variables.input.expectedHeadOid, candidate);
      assert.deepEqual(
        body.variables.input.fileChanges.additions.map((x) => x.path),
        paths,
      );
      state.intentHead = publication;
      if (state.lostCommit) throw Error("limited fake timeout");
      return null;
    }
    if (path === "pulls") {
      if (state.open || state.merged)
        throw Object.assign(Error("already exists"), { status: 422 });
      state.open = true;
      return pr();
    }
    if (path === "pulls/4/merge") {
      assert.equal(body.sha, publication);
      if (state.denied)
        throw Object.assign(Error("synthetic denial"), { status: 405 });
      state.open = false;
      if (state.merged)
        throw Object.assign(Error("already merged"), { status: 405 });
      state.merged = true;
      state.releaseHead = merge;
      if (state.lostMerge) throw Error("limited fake timeout");
      return { merged: true };
    }
    throw Error("unhandled route: " + path);
  }
  const publicAsset = async (url) => {
    state.uploads.push(url);
    return state.badBytes
      ? Buffer.from("wrong bytes")
      : url.endsWith("SHA256SUMS")
        ? sidecar
        : tgz;
  };
  const verifyStage = async () => ({
    repo,
    repositoryId,
    version,
    branch: base,
    candidate,
    artifactId: 10,
    archiveSha256: sha256,
    ...stageBinding,
    reviewFingerprint: approvalFingerprint(input),
    releaseEligible: true,
    counts: { sent: 10, originals: 10, qualified: 10, unknown: 0 },
  });
  return { state, io: { api, publicAsset, verifyStage } };
}

test("review-only returns a deterministic exact-byte fingerprint without mutation", async () => {
  const { io, state } = fake();
  const { phase, approvalFingerprint: selected } = await reconcile(args, io);
  assert.equal(phase, "READY_REVIEW_ONLY");
  assert.equal(selected, approval);
  assert.deepEqual(state.observedWrites, []);
});

test("release display accepts four rows and unordered rows while retaining valid links", async () => {
  const blocks = [
    rows(version, "4.7.7", "4.7.6") + "\n" + rows("4.7.5", "4.7.4", "4.7.3").split("\n")[0],
    rows("4.7.7", version, "4.7.6"),
  ];
  for (const block of blocks) {
    const input = { ...args, readmes: [readme(0, block), readme(1, block)] };
    const { io, state } = fake({}, input);
    assert.equal((await reconcile(input, io)).phase, "READY_REVIEW_ONLY");
    assert.deepEqual(state.observedWrites, []);
  }
});

test("release display rejects body changes and a wrong new-release link", async () => {
  const bodyChange = readmes.map((text) => text.replace("End.", "Changed body.\n\nEnd."));
  const bodyInput = { ...args, readmes: bodyChange };
  await assert.rejects(() => reconcile(bodyInput, fake({}, bodyInput).io), /README_CHANGED_OUTSIDE_RELEASE_ROWS/);

  const wrongLink = readmes.map((text) => text.replace(
    "https://github.com/" + repo + "/releases/tag/v" + version,
    "https://github.com/other-owner/other-project/releases/tag/v" + version,
  ));
  const linkInput = { ...args, readmes: wrongLink };
  await assert.rejects(() => reconcile(linkInput, fake({}, linkInput).io), /INVALID_README_ROW/);
});

test("one authorized owner PR followed by public readback; repeated run does not write", async () => {
  const { io, state } = fake();
  const apply = { ...args, approval };
  assert.equal((await reconcile(apply, io)).phase, "WAIT_PUBLISHER");
  assert.deepEqual(state.observedWrites, [
    ["POST", "git/refs"],
    ["POST", "graphql"],
    ["POST", "pulls"],
    ["PUT", "pulls/4/merge"],
  ]);
  assert.equal((await reconcile(apply, io)).phase, "WAIT_PUBLISHER");
  state.pub = true;
  state.tagHead = merge;
  const result = await reconcile(apply, io);
  assert.equal(result.phase, "PUBLISHED_VERIFIED");
  assert.equal(result.archiveSha256, sha256);
  assert.equal(state.uploads.length, 2);
  assert.equal(state.observedWrites.length, 4);
});

test("lost write results reconcile; a protected merge denial is not retried", async () => {
  const one = fake({ lostMerge: true, lostCommit: true });
  assert.equal(
    (await reconcile({ ...args, approval }, one.io)).phase,
    "WAIT_PUBLISHER",
  );
  assert.equal(one.state.observedWrites.length, 4);
  const two = fake({ denied: true });
  assert.equal(
    (await reconcile({ ...args, approval }, two.io)).phase,
    "WAIT_OR_BLOCKED_BY_PR_POLICY",
  );
  assert.equal(
    two.state.observedWrites.filter(([verb]) => verb === "PUT").length,
    1,
  );
});

test("bad approval, other PR, stale ref, expired artifact, and non-owner block writes", async () => {
  for (const [initial, override, pattern] of [
    [{}, { approval: "f".repeat(64) }, /APPROVAL_DIGEST_MISMATCH/],
    [{ unrelated: true }, {}, /ANOTHER_PR_TARGETS_RELEASE/],
    [{ owner: false }, {}, /EXISTING_OWNER_IDENTITY_REQUIRED/],
    [{ releaseHead: merge }, {}, /RELEASE_BRANCH_MOVED_OR_PR_CLOSED/],
    [{ tagHead: candidate }, {}, /EXISTING_RELEASE_NOT_OWNED/],
    [{ expired: true }, {}, /ARTIFACT_NOT_FROM_THIS_CANDIDATE/],
    [
      { oldIntent: { publish: true, version, evalGate: {} } },
      {},
      /CANNOT_REMOVE_CURRENT_EVAL_GATE/,
    ],
    [
      { intentHead: publication, open: true, extra: true },
      {},
      /PUBLICATION_CHANGED_UNTESTED_FILES/,
    ],
  ]) {
    const { io, state } = fake(initial);
    await assert.rejects(
      () => reconcile({ ...args, approval, ...override }, io),
      pattern,
    );
    assert.deepEqual(state.observedWrites, []);
  }
});

test("only the authorized original interrupted Publisher run can resume once", async () => {
  const { io, state } = fake({
    merged: true,
    intentHead: publication,
    releaseHead: merge,
    run: {
      id: 14,
      status: "completed",
      conclusion: "cancelled",
      run_attempt: 1,
    },
  });
  assert.equal((await reconcile(args, io)).phase, "BLOCKED_PUBLISHER");
  await assert.rejects(
    () => reconcile({ ...args, approval, recoveryRun: 21 }, io),
    /RECOVERY_NEEDS_ORIGINAL/,
  );
  assert.equal(
    (await reconcile({ ...args, approval, recoveryRun: 14 }, io)).phase,
    "RECOVERY_STARTED",
  );
  assert.equal((await reconcile(args, io)).phase, "WAIT_PUBLISHER");
  assert.deepEqual(state.observedWrites, [["POST", "actions/runs/14/rerun"]]);
});

test("public digest mismatch or a wrongly tagged merge must never report publication", async () => {
  for (const [addition, pattern] of [
    [{ badBytes: true }, /PUBLIC_ASSET_BYTES_DIFFER/],
    [{ tagHead: candidate }, /EXISTING_TAG_OR_MERGE_CONFLICT/],
    [{ wrongParent: true }, /PUBLICATION_FIRST_PARENT_DIFFERS/],
  ]) {
    const { io, state } = fake({
      pub: true,
      tagHead: merge,
      merged: true,
      ...addition,
    });
    await assert.rejects(() => reconcile(args, io), pattern);
    assert.deepEqual(state.observedWrites, []);
  }
});

test("one interface discovers a different repository and version from the handoff; wrong version stops", async () => {
  const anotherRepo = "other-owner/other-project",
    anotherVersion = "20.12.9",
    anotherID = 45320;
  const newArgs = {
    repo: anotherRepo,
    repositoryId: anotherID,
    review: JSON.stringify({ ...JSON.parse(review), version: anotherVersion }),
    readmes: readmes.map((v) =>
      v
        .replaceAll(repo, anotherRepo)
        .replaceAll("4.7.8", anotherVersion)
        .replaceAll("4.7.7", "20.12.8")
        .replaceAll("4.7.6", "20.12.7"),
    ),
  };
  const { io, state } = fake({}, newArgs);
  const handoff = {
    candidate: {
      repo: anotherRepo,
      version: anotherVersion,
      sha: candidate,
      branch: "release/" + anotherVersion,
    },
    artifact: { id: 10, tarSha256: sha256, headSha: candidate },
  };
  const exact = await publicationInputs(
    { handoff, review: newArgs.review, readmes: newArgs.readmes },
    io.api,
  );
  assert.deepEqual(exact, newArgs);
  await assert.rejects(
    () =>
      publicationInputs({ handoff, review, readmes: newArgs.readmes }, io.api),
    /HANDOFF_DOES_NOT_MATCH_REVIEW/,
  );
  const outcome = await reconcile(
    { ...exact, stageBinding, approval: approvalFingerprint(exact) },
    io,
  );
  assert.equal(outcome.phase, "WAIT_PUBLISHER");
  assert.equal(outcome.tag, "v" + anotherVersion);
  assert.equal(state.observedWrites.length, 4);
  assert.ok(outcome.code && outcome.time && outcome.next);
});

test("even the real candidate and tarball with a rehashed forged review cannot start publication", async () => {
  const { io, state } = fake();
  const forged = {
    ...args,
    review: JSON.stringify({
      ...JSON.parse(review),
      notes: "Forged batch: 10/10/10",
    }),
  };
  await assert.rejects(
    () => reconcile({ ...forged, approval: approvalFingerprint(forged) }, io),
    /STAGE_QUALIFICATION_UNPROVEN_OR_MISMATCHED/,
  );
  const noVerifier = { api: io.api, publicAsset: io.publicAsset };
  await assert.rejects(
    () => reconcile({ ...args, approval }, noVerifier),
    /TRUSTED_STAGE_VERIFIER_REQUIRED/,
  );
  await assert.rejects(
    () =>
      reconcile(
        {
          ...args,
          approval,
          stageBinding: {
            ...stageBinding,
            resultSha256: "a".repeat(64),
          },
        },
        io,
      ),
    /STAGE_QUALIFICATION_UNPROVEN_OR_MISMATCHED/,
  );
  assert.deepEqual(state.observedWrites, []);
});

test("Stage qualification withdrawn on the pre-merge read never merges the prepared PR", async () => {
  const { io, state } = fake();
  const trusted = io.verifyStage;
  let verified = 0;
  io.verifyStage = async () => ({
    ...(await trusted()),
    releaseEligible: verified++ === 0,
  });
  await assert.rejects(
    () => reconcile({ ...args, approval }, io),
    /STAGE_QUALIFICATION_UNPROVEN_OR_MISMATCHED/,
  );
  assert.deepEqual(state.observedWrites, [
    ["POST", "git/refs"],
    ["POST", "graphql"],
    ["POST", "pulls"],
  ]);
  assert.equal(state.open, true);
  assert.equal(state.merged, false);
});

test("two callers reuse one reserved branch/PR; a competing input cannot alter it", async () => {
  const { io, state } = fake();
  // Two different processes are represented by interleaving awaits over a
  // common GitHub state. Limit the fake server to one reference and PR.
  const original = io.api;
  const accepted = { creates: 0, commits: 0, merges: 0 };
  io.api = async (uri, opt) => {
    await Promise.resolve();
    if (uri.endsWith("/git/refs") && opt.method === "POST") {
      if (state.intentHead)
        throw Object.assign(Error("exists"), { status: 422 });
      accepted.creates++;
    }
    if (uri === "graphql") {
      if (state.intentHead !== candidate) throw Error("compare-and-set race");
      accepted.commits++;
    }
    if (uri.endsWith("/merge") && opt.method === "PUT" && !state.merged)
      accepted.merges++;
    return original(uri, opt);
  };
  const results = await Promise.allSettled([
    reconcile({ ...args, approval }, io),
    reconcile({ ...args, approval }, io),
  ]);
  assert.equal(
    results.some(
      (r) => r.status === "fulfilled" && r.value.phase === "WAIT_PUBLISHER",
    ),
    true,
  );
  assert.deepEqual(accepted, { creates: 1, commits: 1, merges: 1 });
  const wrong = {
    ...args,
    review: JSON.stringify({ ...JSON.parse(review), notes: "different notes" }),
  };
  await assert.rejects(
    () => reconcile({ ...wrong, approval: approvalFingerprint(wrong) }, io),
    /PUBLICATION_FILES_DIFFER/,
  );
  assert.deepEqual(accepted, { creates: 1, commits: 1, merges: 1 });
});

test("tiered verified evidence binds exact count and accepts only quality-only misses", async () => {
  for (const total of [10, 20, 30]) {
    const binding = { ...stageBinding, policyId: "stage-native-tiered-90-quality-v1", questionCount: total,minPassRateBps:9000,minQualified:total*.9 };
    const q = total * 9 / 10;
    const count = { sent: total, originals: total, qualified: q, unknown: 0, redline: 0, unscored: 0, flowFaults: 0, runtimeFaults: 0 };
    const code = `SAME_BATCH_${q}_OF_${total}_QUALITY_ONLY`;
    const proof = { questionCount: total,minPassRateBps:9000,minQualified:q, policyId: "stage-native-tiered-90-quality-v1", runtimeHealthy: true, qualificationCode: code, counts: count };
    for (const [bind, delta, success] of [
      [binding, {}, true], [binding,{minPassRateBps:9500},false], [binding,{minQualified:0},false], [{...binding,minPassRateBps:10000,minQualified:total},{minPassRateBps:10000,minQualified:total},false], [{ ...binding, policyId: "wrong-policy" }, {policyId: "wrong-policy"}, false],
      [binding, { counts: { ...count, qualified: total }, qualificationCode: `SAME_BATCH_${total}_OF_${total}` }, true],
      [binding, { counts: { ...count, qualified: q - 1 }, qualificationCode: `SAME_BATCH_${q-1}_OF_${total}_QUALITY_ONLY` }, false],
      [stageBinding, {}, false], [binding, { questionCount: total === 20 ? 10 : 20 }, false],
      [binding, { runtimeHealthy: false }, false], [binding, { qualificationCode: "" }, false],
      ...["unknown", "redline", "unscored", "flowFaults", "runtimeFaults"].flatMap(k =>
        [1, undefined].map(v => [binding, { counts: { ...count, [k]: v } }, false])),
      [binding, { counts: { ...count, originals: total - 1 } }, false],
      [binding, { counts: { ...count, sent: total - 1 } }, false]
    ]) {
      const { io, state } = fake();
      const original = io.verifyStage;
      io.verifyStage = async () => ({ ...(await original()), ...proof, ...delta });
      const attempt = reconcile({ ...args, stageBinding: bind, approval }, io);
      if (success) assert.equal((await attempt).phase, "WAIT_PUBLISHER");
      else { await assert.rejects(attempt, /QUALIFICATION_UNPROVEN/); assert.deepEqual(state.observedWrites, []); }
    }
  }
});
