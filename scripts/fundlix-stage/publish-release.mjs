#!/usr/bin/env node
// Drive the existing protected GitHub Publisher. Never creates a tag/release,
// changes credentials, or processes a PR outside its own reserved branch.
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const isSha = (value) =>
  typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const isDigest = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{64}$/.test(value) &&
  !/^0+$/.test(value);
const isId = (value) => Number.isSafeInteger(value) && value > 0;
const isVersion = (v) =>
  typeof v === "string" && /^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/.test(v);
const need = (value, reason) => {
  if (!value) throw Error(reason);
};
const fileNames = [".github/release.json", "README.md", "README.zh-CN.md"];
const headings = [
  "**Three recent GitHub releases**",
  "**最近三个 GitHub 正式发布**",
];
const bundle = "fundlix-linux-x64.tar.gz";
const manifest = "SHA256SUMS";
const bound = 128 * 1024 * 1024;
const publisherPath = ".github/workflows/release.yml";
const assetPath = "actions/workflows/quickstart.yml";
const json = (data) => JSON.stringify(data, null, 2) + "\n";
const enc = encodeURIComponent;
const repoPattern = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/;
const objectKeysEqual = (object, keys) =>
  object &&
  !Array.isArray(object) &&
  Object.keys(object).sort().join("|") === [...keys].sort().join("|");
const versions = (s) => s.split(".").map(Number);
const later = (v, w) => {
  const a = versions(v),
    b = versions(w);
  const index = a.findIndex((n, i) => n !== b[i]);
  return index >= 0 && a[index] > b[index];
};

function readmeBlock(value, heading, repo) {
  const marker = "\n" + heading + "\n\n";
  const index = value.indexOf(marker),
    from = index + marker.length;
  const to = value.indexOf("\n\n", from);
  need(
    index >= 0 && to > from && index === value.lastIndexOf(marker),
    "INVALID_README_BLOCK",
  );
  const rows = value.slice(from, to).split("\n");
  const expected = "https://github.com/" + repo + "/releases/tag/";
  const tags = rows.map((row) => {
    const match = /^- \*\*\[(v[^\]]+)\]\(([^)]+)\)/.exec(row);
    need(
      match && isVersion(match[1].slice(1)) && expected + match[1] === match[2],
      "INVALID_README_ROW",
    );
    return match[1];
  });
  need(new Set(tags).size === tags.length, "DUPLICATE_README_RELEASE_TAG");
  return { tags, outside: value.slice(0, from) + value.slice(to) };
}

export function validateReadmeUpdate(oldText, freshText, heading, repo, tag) {
  const old = readmeBlock(oldText, heading, repo);
  const fresh = readmeBlock(freshText, heading, repo);
  need(
    old.outside === fresh.outside &&
      fresh.tags.includes(tag) &&
      fresh.tags
        .filter((entry) => entry !== tag)
        .every((entry) => old.tags.includes(entry)),
    "README_CHANGED_OUTSIDE_RELEASE_ROWS",
  );
}

export function approvalFingerprint({ repo, repositoryId, review, readmes }) {
  return digest(
    json({
      repo,
      repositoryId,
      reviewSha256: digest(review),
      readmeSha256: readmes.map((x) => digest(x)),
    }),
  );
}

// The Stage consumer already pins these values. Resolve the canonical
// repository ID from GitHub if handoff carries no ID; publication eligibility
// separately checks the exact artifact. After publish the temporary CI object
// may expire, but the real GitHub Release must remain verifiable.
export async function publicationInputs({ handoff, review, readmes }, api) {
  const candidate = handoff?.candidate,
    asset = handoff?.artifact,
    intent = JSON.parse(review);
  need(
    typeof candidate?.repo === "string" &&
      repoPattern.test(candidate.repo) &&
      ![".", ".."].includes(candidate.repo.split("/")[1]) &&
      isVersion(candidate.version) &&
      candidate.branch === "release/" + candidate.version &&
      candidate.version === intent.version &&
      isSha(candidate.sha) &&
      candidate.sha === intent.candidateSha &&
      isId(asset?.id) &&
      asset.id === intent.deploymentAsset?.artifactId &&
      asset.headSha === candidate.sha &&
      isDigest(asset.tarSha256) &&
      asset.tarSha256 === intent.deploymentAsset?.sha256,
    "HANDOFF_DOES_NOT_MATCH_REVIEW",
  );
  const repository = await api("repos/" + candidate.repo, {});
  need(
    repository?.full_name === candidate.repo &&
      repository.private === false &&
      isId(repository.id) &&
      (candidate.repositoryId === undefined ||
        candidate.repositoryId === repository.id),
    "HANDOFF_REPOSITORY_MISMATCH",
  );
  return { repo: candidate.repo, repositoryId: repository.id, review, readmes };
}

const nextSteps = {
  READY_REVIEW_ONLY: "SUPPLY_EXISTING_APPROVED_FINGERPRINT",
  WAIT_PR_MERGEABLE: "POLL_SAME_OWNER_PR",
  WAIT_OR_BLOCKED_BY_PR_POLICY: "READ_BRANCH_PROTECTION_RESULT",
  WAIT_PUBLISHER: "POLL_EXACT_MERGE_WORKFLOW",
  WAIT_PUBLIC_READBACK: "POLL_SAME_TAG_AND_ASSETS",
  RECOVERY_STARTED: "POLL_ORIGINAL_RUN",
  BLOCKED_PUBLISHER: "INSPECT_EXACT_WORKFLOW_OUTCOME",
  BLOCKED_SUPERSEDED: "STOP_NO_TAG_OR_BRANCH_REWRITE",
  PUBLISHED_VERIFIED: "ALLOW_SEPARATE_VERIFIED_BACKMERGE",
};

// api(route, {method, body, missing}): resolved JSON, or null only for a requested
// 404. publicAsset(url, byteCount): anonymous bounded byte download.
export async function reconcile(
  {
    repo,
    repositoryId,
    review,
    readmes,
    approval = null,
    recoveryRun = null,
    stageBinding = null,
  },
  { api, publicAsset, verifyStage },
) {
  need(
    typeof repo === "string" &&
      repoPattern.test(repo) &&
      repo.split("/")[1] !== "." &&
      repo.split("/")[1] !== ".." &&
      isId(repositoryId),
    "BAD_REPOSITORY",
  );
  need(
    typeof review === "string" &&
      Buffer.byteLength(review) <= 65536 &&
      readmes?.length === 2 &&
      readmes.every(
        (r) => typeof r === "string" && Buffer.byteLength(r) <= 65536,
      ),
    "BAD_REVIEW_FILES",
  );
  const intent = JSON.parse(review);
  need(
    objectKeysEqual(intent, [
      "publish",
      "version",
      "notes",
      "candidateSha",
      "deploymentAsset",
    ]) &&
      intent.publish === false &&
      isVersion(intent.version) &&
      isSha(intent.candidateSha) &&
      typeof intent.notes === "string" &&
      intent.notes.trim() &&
      intent.notes.length <= 50000 &&
      !/__\w+__/.test(intent.notes) &&
      objectKeysEqual(intent.deploymentAsset, ["artifactId", "sha256"]) &&
      isId(intent.deploymentAsset.artifactId) &&
      isDigest(intent.deploymentAsset.sha256),
    "BAD_REVIEW_INTENT",
  );
  const fingerprint = approvalFingerprint({
    repo,
    repositoryId,
    review,
    readmes,
  });
  need(
    approval === null || approval === fingerprint,
    "APPROVAL_DIGEST_MISMATCH",
  );
  need(
    recoveryRun === null || (approval && isId(recoveryRun)),
    "UNAPPROVED_RECOVERY",
  );
  const owner = repo.split("/")[0],
    { version, candidateSha: candidate, deploymentAsset: asset } = intent;
  const branch = "release/" + version,
    headBranch = "publish-intent/" + version,
    tag = "v" + version;
  const content = [json({ ...intent, publish: true }), ...readmes];
  async function requireManagedStage() {
    need(typeof verifyStage === "function", "TRUSTED_STAGE_VERIFIER_REQUIRED");
    const tiered = stageBinding != null && Object.hasOwn(stageBinding, "questionCount");
    const total = tiered ? stageBinding.questionCount : 10;
    need(
      [10, 20, 30].includes(total) && (!tiered || (Number.isInteger(stageBinding.minPassRateBps) && stageBinding.minPassRateBps >= 9000 && stageBinding.minPassRateBps <= 10000 && stageBinding.minQualified === Math.ceil(total * stageBinding.minPassRateBps / 10000))) && objectKeysEqual(stageBinding, [
        "planSha256",
        "observerRevision",
        "resultSha256",
        "policyId",
        ...(tiered ? ["questionCount","minPassRateBps","minQualified"] : []),
      ]) &&
        isDigest(stageBinding.planSha256) &&
        isSha(stageBinding.observerRevision) &&
        isDigest(stageBinding.resultSha256) &&
        typeof stageBinding.policyId === "string" &&
        /^[a-z][a-z0-9-]{2,95}$/.test(stageBinding.policyId),
      "STAGE_VERIFICATION_BINDING_REQUIRED",
    );
    // The managed driver must read or cryptographically verify its own Stage
    // evidence. It must not implement this hook as identity/echo, read an
    // untrusted caller-supplied file, or derive eligibility from the notes.
    const expected = Object.freeze({
      repo,
      repositoryId,
      version,
      branch,
      candidate,
      artifactId: asset.artifactId,
      archiveSha256: asset.sha256,
      ...stageBinding,
      reviewFingerprint: fingerprint,
    });
    let proof;
    try {
      proof = await verifyStage(expected);
    } catch {
      throw Error("TRUSTED_STAGE_VERIFIER_UNAVAILABLE");
    }
    const qualified = proof?.counts?.qualified;
    const qualityCode = qualified === total ? `SAME_BATCH_${total}_OF_${total}` :
      `SAME_BATCH_${qualified}_OF_${total}_QUALITY_ONLY`;
    need(
      proof?.releaseEligible === true &&
        ["questionCount","minPassRateBps","minQualified"].every(k => Object.hasOwn(proof,k) === tiered) &&
        (!tiered || (stageBinding.policyId === "stage-native-tiered-90-quality-v1" && proof.runtimeHealthy === true && proof.qualificationCode === qualityCode && qualified >= stageBinding.minQualified &&
          ["redline", "unscored", "flowFaults", "runtimeFaults"].every(k => proof.counts?.[k] === 0))) &&
        proof?.counts?.sent === total &&
        proof.counts.originals === total &&
        proof.counts.unknown === 0 &&
        Number.isInteger(proof.counts.qualified) &&
        proof.counts.qualified >= 0 &&
        proof.counts.qualified <= proof.counts.originals &&
        Object.entries(expected).every(([key, value]) => proof[key] === value),
      "STAGE_QUALIFICATION_UNPROVEN_OR_MISMATCHED",
    );
  }
  const out = (phase, extra = {}) => ({
    phase,
    code: phase,
    time: new Date().toISOString(),
    next: nextSteps[phase],
    repo,
    version,
    tag,
    candidate,
    approvalFingerprint: fingerprint,
    ...extra,
  });
  const get = (p = "", missing = false) =>
    api("repos/" + repo + (p ? "/" + p : ""), { missing });
  const sameRepo = (row) =>
    row?.id === repositoryId &&
    row.full_name === repo &&
    row.owner?.login === owner;
  const post = (p, body, method = "POST") =>
    api("repos/" + repo + "/" + p, { method, body });
  const ref = async (type, name, missing = false) => {
    const row = await get("git/ref/" + type + "/" + name, missing);
    if (row === null) return null;
    need(
      row.ref === "refs/" + type + "/" + name && isSha(row.object?.sha),
      "UNEXPECTED_REF",
    );
    if (row.object.type === "commit") return row.object.sha;
    need(type === "tags" && row.object.type === "tag", "UNEXPECTED_REF_OBJECT");
    const object = (await get("git/tags/" + row.object.sha)).object;
    need(
      object?.type === "commit" && isSha(object.sha),
      "UNEXPECTED_TAG_TARGET",
    );
    return object.sha;
  };
  async function file(path, sha) {
    const row = await get("contents/" + path + "?ref=" + sha);
    need(
      row.type === "file" &&
        row.encoding === "base64" &&
        typeof row.content === "string" &&
        row.content.length <= 262144,
      "UNEXPECTED_FILE",
    );
    const bytes = Buffer.from(row.content, "base64");
    need(
      bytes.length <= 131072 && bytes.toString("utf8").charCodeAt(0) !== 0xfeff,
      "UNEXPECTED_FILE_BYTES",
    );
    return bytes;
  }
  async function exactFiles(head) {
    const actual = await Promise.all(fileNames.map((p) => file(p, head)));
    need(
      actual.every((b, i) => b.equals(Buffer.from(content[i]))),
      "PUBLICATION_FILES_DIFFER",
    );
    const changes = await get("compare/" + candidate + "..." + head);
    need(
      changes.merge_base_commit?.sha === candidate &&
        changes.files?.length === 3 &&
        fileNames.every((p) =>
          changes.files.some(
            (f) =>
              f.filename === p &&
              f.status === "modified" &&
              !f.previous_filename,
          ),
        ),
      "PUBLICATION_CHANGED_UNTESTED_FILES",
    );
  }
  async function exactCommit(sha, single) {
    const commit = await get("commits/" + sha);
    need(
      commit.sha === sha &&
        commit.parents?.[0]?.sha === candidate &&
        (!single || commit.parents.length === 1),
      "PUBLICATION_FIRST_PARENT_DIFFERS",
    );
    await exactFiles(sha);
  }
  async function auth() {
    const user = await api("user", {});
    need(
      user?.login === owner && user.type === "User",
      "EXISTING_OWNER_IDENTITY_REQUIRED",
    );
  }
  // Never replay a write on timeout. Re-running begins by observing last state.
  async function observedWrite(write, observe, error) {
    try {
      await write();
    } catch {
      /* outcome unknown until fresh read-back */
    }
    const seen = await observe();
    need(seen, error);
    return seen;
  }
  async function listOwn() {
    const rows = await get(
      "pulls?state=all&base=" +
        enc(branch) +
        "&head=" +
        enc(owner + ":" + headBranch) +
        "&per_page=10",
    );
    need(
      Array.isArray(rows) && rows.length <= 1,
      "AMBIGUOUS_OWN_PUBLICATION_PR",
    );
    if (!rows.length) return null;
    const summary = rows[0];
    need(isId(summary.number), "INVALID_PR_NUMBER");
    const pr = await get("pulls/" + summary.number);
    need(
      pr.number === summary.number &&
        sameRepo(pr.base?.repo) &&
        sameRepo(pr.head?.repo) &&
        pr.base.ref === branch &&
        pr.head.ref === headBranch &&
        pr.user?.login === owner &&
        isSha(pr.head.sha) &&
        pr.draft === false,
      "PR_NOT_THE_OWNER_PUBLICATION",
    );
    return pr;
  }
  async function noCompetitors(pr) {
    const rows = await get(
      "pulls?state=open&base=" + enc(branch) + "&per_page=10",
    );
    need(
      Array.isArray(rows) &&
        rows.every((r) => r.number === pr?.number) &&
        rows.length <= 1,
      "ANOTHER_PR_TARGETS_RELEASE",
    );
  }
  async function isExactArtifact() {
    const [info, workflow] = await Promise.all([
      get("actions/artifacts/" + asset.artifactId),
      get(assetPath),
    ]);
    const runId = info.workflow_run?.id;
    need(
      info.id === asset.artifactId &&
        info.expired === false &&
        info.name === "fundlix-release-linux-x64-" + candidate &&
        isId(runId) &&
        info.workflow_run?.repository_id === repositoryId &&
        info.workflow_run?.head_repository_id === repositoryId &&
        info.workflow_run?.head_branch === branch &&
        info.workflow_run?.head_sha === candidate &&
        /^sha256:[a-f0-9]{64}$/.test(info.digest || "") &&
        isId(info.size_in_bytes) &&
        info.size_in_bytes <= bound + 1024 * 1024 &&
        workflow.path === ".github/workflows/quickstart.yml",
      "ARTIFACT_NOT_FROM_THIS_CANDIDATE",
    );
    const run = await get("actions/runs/" + runId);
    need(
      run.id === runId &&
        run.workflow_id === workflow.id &&
        run.status === "completed" &&
        run.conclusion === "success" &&
        ["push", "workflow_dispatch"].includes(run.event) &&
        run.head_branch === branch &&
        run.head_sha === candidate &&
        sameRepo(run.repository) &&
        sameRepo(run.head_repository),
      "CANDIDATE_PACKAGING_NOT_GREEN",
    );
  }
  async function runFor(sha) {
    const meta = await get("actions/workflows/release.yml");
    need(
      meta.path === publisherPath && isId(meta.id),
      "PUBLISHER_WORKFLOW_NOT_FOUND",
    );
    const rows = (
      await get(
        "actions/workflows/" +
          meta.id +
          "/runs?event=push&head_sha=" +
          sha +
          "&per_page=10",
      )
    ).workflow_runs;
    need(Array.isArray(rows) && rows.length <= 1, "AMBIGUOUS_PUBLICATION_RUN");
    if (!rows.length) return null;
    const run = await get("actions/runs/" + rows[0].id);
    need(
      isId(run.id) &&
        run.id === rows[0].id &&
        run.workflow_id === meta.id &&
        run.path === publisherPath &&
        run.head_sha === sha &&
        run.head_branch === branch &&
        run.event === "push" &&
        sameRepo(run.repository) &&
        sameRepo(run.head_repository),
      "UNEXPECTED_PUBLICATION_RUN",
    );
    return run;
  }
  async function publicProof(pub, tagTarget, mergeSha) {
    need(
      tagTarget === mergeSha &&
        pub.tag_name === tag &&
        pub.name === tag &&
        pub.body === intent.notes &&
        pub.draft === false &&
        pub.prerelease === false &&
        pub.published_at &&
        isId(pub.id),
      "PUBLIC_RELEASE_NOT_EXACT",
    );
    const sidecar = Buffer.from(asset.sha256 + "  " + bundle + "\n");
    const assets = await get("releases/" + pub.id + "/assets?per_page=3");
    need(assets?.length === 2, "PUBLIC_ASSETS_NOT_COMPLETE");
    const expected = [
      [bundle, asset.sha256, bound],
      [manifest, digest(sidecar), sidecar.length],
    ];
    await Promise.all(
      expected.map(async ([name, hash, cap]) => {
        const row = assets.find((a) => a.name === name);
        const url =
          "https://github.com/" +
          repo +
          "/releases/download/" +
          tag +
          "/" +
          name;
        need(
          row &&
            row.state === "uploaded" &&
            row.digest === "sha256:" + hash &&
            isId(row.size) &&
            row.size <= cap &&
            row.browser_download_url === url,
          "PUBLIC_ASSET_METADATA_DIFFERS",
        );
        const bytes = await publicAsset(url, row.size);
        need(
          bytes.length === row.size &&
            digest(bytes) === hash &&
            (name !== manifest || bytes.equals(sidecar)),
          "PUBLIC_ASSET_BYTES_DIFFER",
        );
      }),
    );
    return {
      releaseId: pub.id,
      mergeSha,
      archiveSha256: asset.sha256,
      assetCount: 2,
    };
  }

  const repository = await get();
  need(
    sameRepo(repository) && repository.private === false,
    "REPOSITORY_IDENTITY_MISMATCH",
  );
  const [releaseHead, tagTarget, pub, pr] = await Promise.all([
    ref("heads", branch),
    ref("tags", tag, true),
    get("releases/tags/" + tag, true),
    listOwn(),
  ]);
  if (pr?.merged) {
    const sha = pr.merge_commit_sha;
    need(
      isSha(sha) &&
        pr.merged_by?.login === owner &&
        (!tagTarget || tagTarget === sha),
      "EXISTING_TAG_OR_MERGE_CONFLICT",
    );
    await exactCommit(sha, false);
    if (pub && !pub.draft)
      return out("PUBLISHED_VERIFIED", {
        pr: pr.number,
        ...(await publicProof(pub, tagTarget, sha)),
      });
    if (releaseHead !== sha)
      return out("BLOCKED_SUPERSEDED", { pr: pr.number, mergeSha: sha });
    const run = await runFor(sha);
    if (!run) return out("WAIT_PUBLISHER", { pr: pr.number, mergeSha: sha });
    if (run.status !== "completed")
      return out("WAIT_PUBLISHER", {
        pr: pr.number,
        mergeSha: sha,
        runId: run.id,
      });
    if (run.conclusion === "success")
      return out("WAIT_PUBLIC_READBACK", {
        pr: pr.number,
        mergeSha: sha,
        runId: run.id,
      });
    if (recoveryRun !== null) {
      need(
        recoveryRun === run.id &&
          ["cancelled", "timed_out"].includes(run.conclusion) &&
          run.run_attempt === 1,
        "RECOVERY_NEEDS_ORIGINAL_INTERRUPTED_RUN",
      );
      await requireManagedStage();
      await auth();
      need(
        (await ref("heads", branch)) === sha,
        "RELEASE_BRANCH_MOVED_DURING_RECOVERY",
      );
      await observedWrite(
        () => post("actions/runs/" + run.id + "/rerun"),
        async () => {
          const fresh = await runFor(sha);
          return (
            fresh &&
            (fresh.run_attempt > run.run_attempt ||
              fresh.status !== "completed")
          );
        },
        "RECOVERY_WRITE_UNCERTAIN_DO_NOT_REPLAY",
      );
      return out("RECOVERY_STARTED", {
        pr: pr.number,
        mergeSha: sha,
        runId: run.id,
      });
    }
    return out("BLOCKED_PUBLISHER", {
      pr: pr.number,
      mergeSha: sha,
      runId: run.id,
      conclusion: run.conclusion,
    });
  }
  need(!tagTarget && !pub, "EXISTING_RELEASE_NOT_OWNED_BY_THIS_PR");
  need(
    releaseHead === candidate && (!pr || pr.state === "open"),
    "RELEASE_BRANCH_MOVED_OR_PR_CLOSED",
  );
  const latest = (await get("releases/latest")).tag_name;
  need(
    typeof latest === "string" &&
      latest[0] === "v" &&
      isVersion(latest.slice(1)) &&
      later(version, latest.slice(1)),
    "RELEASE_WOULD_NOT_ADVANCE_LATEST",
  );
  const [pkg, lock, oldIntent, ...originalReadmes] = await Promise.all([
    ...[
      "package.json",
      "package-lock.json",
      fileNames[0],
      ...fileNames.slice(1),
    ].map((p) => file(p, candidate)),
  ]);
  const locked = JSON.parse(lock),
    previous = JSON.parse(oldIntent);
  need(
    JSON.parse(pkg).version === version &&
      locked.version === version &&
      locked.packages?.[""]?.version === version,
    "CANDIDATE_VERSION_DIFFERS",
  );
  need(
    !Object.hasOwn(previous, "evalGate") || previous.version !== version,
    "CANNOT_REMOVE_CURRENT_EVAL_GATE",
  );
  readmes.forEach((text, i) => {
    validateReadmeUpdate(
      originalReadmes[i].toString(),
      text,
      headings[i],
      repo,
      tag,
    );
  });
  await Promise.all([noCompetitors(pr), isExactArtifact()]);
  const currentHead = await ref("heads", headBranch, true);
  if (currentHead && currentHead !== candidate)
    await exactCommit(currentHead, true);
  if (pr)
    need(
      pr.head.sha === currentHead && currentHead !== candidate,
      "PUBLICATION_PR_HEAD_MOVED",
    );
  if (!approval)
    return out("READY_REVIEW_ONLY", {
      branch,
      headBranch,
      pr: pr?.number ?? null,
    });
  await requireManagedStage();
  await auth();
  need(
    (await ref("heads", branch)) === candidate,
    "RELEASE_BRANCH_MOVED_BEFORE_WRITING",
  );
  let ownHead = currentHead,
    owned = pr;
  if (!ownHead)
    ownHead = await observedWrite(
      () =>
        post("git/refs", { ref: "refs/heads/" + headBranch, sha: candidate }),
      () => ref("heads", headBranch, true),
      "BRANCH_WRITE_UNCERTAIN_DO_NOT_REPLAY",
    );
  if (ownHead === candidate)
    ownHead = await observedWrite(
      () =>
        api("graphql", {
          method: "POST",
          body: {
            query:
              "mutation PublishIntent($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input){commit{oid}}}",
            variables: {
              input: {
                branch: {
                  repositoryNameWithOwner: repo,
                  branchName: headBranch,
                },
                expectedHeadOid: candidate,
                message: { headline: "release: publish " + tag },
                fileChanges: {
                  additions: fileNames.map((path, i) => ({
                    path,
                    contents: Buffer.from(content[i]).toString("base64"),
                  })),
                },
              },
            },
          },
        }),
      async () => {
        const sha = await ref("heads", headBranch, true);
        return sha && sha !== candidate ? sha : null;
      },
      "COMMIT_WRITE_UNCERTAIN_DO_NOT_REPLAY",
    );
  await exactCommit(ownHead, true);
  need(
    (await ref("heads", branch)) === candidate,
    "RELEASE_BRANCH_MOVED_BEFORE_PR",
  );
  if (!owned)
    owned = await observedWrite(
      () =>
        post("pulls", {
          title: "release: publish " + tag,
          head: headBranch,
          base: branch,
          draft: false,
          body:
            "Publication only. Candidate: `" +
            candidate +
            "`. Reviewed fingerprint: `" +
            fingerprint +
            "`. The existing protected Publisher handles all tag and asset writes.",
        }),
      listOwn,
      "PR_WRITE_UNCERTAIN_DO_NOT_REPLAY",
    );
  need(
    owned.head.sha === ownHead && owned.state === "open",
    "PUBLICATION_PR_HEAD_MOVED",
  );
  await noCompetitors(owned);
  // Respect required branch checks. Never bypass protection, switch identity,
  // or replace the workflow on a 405/409. Open PR is the durable continuation.
  const fresh = await listOwn();
  need(
    fresh?.number === owned.number &&
      fresh?.head?.sha === ownHead &&
      (await ref("heads", branch)) === candidate,
    "RELEASE_REF_MOVED_BEFORE_MERGE",
  );
  if (fresh.mergeable !== true || fresh.mergeable_state !== "clean") {
    const prState = [
      "blocked",
      "behind",
      "dirty",
      "draft",
      "unknown",
      "unstable",
    ].includes(fresh.mergeable_state)
      ? fresh.mergeable_state
      : "pending";
    return out("WAIT_PR_MERGEABLE", {
      pr: owned.number,
      headSha: ownHead,
      prState,
    });
  }
  await requireManagedStage();
  need(
    (await ref("heads", branch)) === candidate,
    "RELEASE_REF_MOVED_BEFORE_MERGE",
  );
  let reply;
  try {
    reply = await post(
      "pulls/" + owned.number + "/merge",
      { sha: ownHead, merge_method: "merge" },
      "PUT",
    );
  } catch (error) {
    const after = await listOwn();
    if (!after?.merged) {
      if (error?.status === 405)
        return out("WAIT_OR_BLOCKED_BY_PR_POLICY", {
          pr: owned.number,
          headSha: ownHead,
        });
      throw Error("MERGE_WRITE_UNCERTAIN_DO_NOT_REPLAY");
    }
    reply = { merged: true };
  }
  need(reply?.merged === true, "MERGE_NOT_CONFIRMED");
  const after = await listOwn();
  need(
    after?.merged &&
      after.merged_by?.login === owner &&
      isSha(after.merge_commit_sha),
    "MERGE_READBACK_MISSING",
  );
  await exactCommit(after.merge_commit_sha, false);
  return out("WAIT_PUBLISHER", {
    pr: after.number,
    mergeSha: after.merge_commit_sha,
  });
}

async function ghApi(path, { method = "GET", body, missing = false } = {}) {
  const args = ["api", "--hostname", "github.com", "--method", method, path];
  if (body !== undefined) args.push("--input", "-");
  const process = spawn("gh", args, {
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 45000,
  });
  const data = [],
    errors = [];
  let total = 0;
  process.stdout.on("data", (bytes) => {
    total += bytes.length;
    if (total > 5 * 1024 * 1024) process.kill();
    else data.push(bytes);
  });
  process.stderr.on("data", (bytes) => {
    if (errors.length < 16) errors.push(bytes);
  });
  process.stdin.on("error", () => {
    /* materialized by API result */
  });
  process.stdin.end(body === undefined ? undefined : JSON.stringify(body));
  const status = await new Promise((ok, fail) => {
    process.on("error", fail);
    process.on("close", ok);
  });
  if (status !== 0) {
    const code = Number(
      /\(HTTP (\d{3})\)/.exec(Buffer.concat(errors).toString())?.[1],
    );
    if (missing && code === 404) return null;
    throw Object.assign(Error("GITHUB_API_ERROR"), { status: code || null });
  }
  const stdout = Buffer.concat(data).toString();
  return stdout.trim() ? JSON.parse(stdout) : null;
}

async function readPublicAsset(url, expected) {
  const signal = AbortSignal.timeout(45000);
  let r = await fetch(url, { redirect: "manual", signal });
  if ([301, 302, 303, 307, 308].includes(r.status)) {
    const address = new URL(r.headers.get("location"));
    need(
      address.protocol === "https:" &&
        !address.port &&
        !address.username &&
        !address.password &&
        /^(?:release-assets\.githubusercontent\.com|objects\.githubusercontent\.com)$/.test(
          address.hostname,
        ),
      "PUBLIC_ASSET_REDIRECT_NOT_GITHUB",
    );
    r = await fetch(address, { redirect: "error", signal });
  }
  need(r.ok && r.body, "PUBLIC_ASSET_UNAVAILABLE");
  let count = 0;
  const bytes = [];
  for await (const chunk of r.body) {
    count += chunk.byteLength;
    need(count <= expected, "PUBLIC_ASSET_OVER_BYTE_BOUND");
    bytes.push(Buffer.from(chunk));
  }
  return Buffer.concat(bytes);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const [handoffPath, reviewPath, en, zh, ...flags] = process.argv.slice(2);
    need(
      handoffPath && reviewPath && en && zh,
      "NEED_HANDOFF_REVIEW_AND_BILINGUAL_READMES",
    );
    const opt = Object.create(null);
    for (const flag of flags) {
      const m = /^--(apply|resume-run|wait)=(\w+)$/.exec(flag);
      need(m && !Object.hasOwn(opt, m[1]), "UNKNOWN_OR_DUPLICATE_FLAG");
      opt[m[1]] = m[2];
    }
    // A standalone invocation can only observe. Users cannot register a
    // verifier via a command-line path, an env var, or an artifact.
    need(
      opt.apply === undefined && opt["resume-run"] === undefined,
      "TRUSTED_STAGE_VERIFIER_REQUIRED",
    );
    const [handoffBytes, review, ...readmes] = await Promise.all(
      [handoffPath, reviewPath, en, zh].map(async (p) => {
        const info = await stat(p);
        need(info.isFile() && info.size <= 65536, "UNEXPECTED_LOCAL_INPUT");
        const value = await readFile(p, "utf8");
        need(Buffer.byteLength(value) <= 65536, "UNEXPECTED_LOCAL_INPUT");
        return value;
      }),
    );
    const params = {
      ...(await publicationInputs(
        { handoff: JSON.parse(handoffBytes), review, readmes },
        ghApi,
      )),
      approval: opt.apply ?? null,
      recoveryRun:
        opt["resume-run"] === undefined ? null : Number(opt["resume-run"]),
    };
    const seconds = opt.wait === undefined ? 0 : Number(opt.wait);
    need(
      Number.isSafeInteger(seconds) && seconds >= 0 && seconds <= 1800,
      "INVALID_WAIT_WINDOW",
    );
    const deadline = Date.now() + seconds * 1000;
    const transport = { api: ghApi, publicAsset: readPublicAsset };
    let state;
    for (;;) {
      state = await reconcile(params, transport);
      // A caller may keep watching while GitHub evaluates the PR and runs its
      // publisher. It never replays an uncertain write or a refused merge.
      console.log(JSON.stringify(state));
      if (
        seconds === 0 ||
        Date.now() >= deadline ||
        ![
          "WAIT_PR_MERGEABLE",
          "WAIT_PUBLISHER",
          "WAIT_PUBLIC_READBACK",
          "RECOVERY_STARTED",
        ].includes(state.phase)
      )
        break;
      if (state.phase === "RECOVERY_STARTED") params.recoveryRun = null;
      await new Promise((ok) =>
        setTimeout(ok, Math.min(15000, Math.max(0, deadline - Date.now()))),
      );
    }
    if (
      state.phase.startsWith("BLOCKED") ||
      state.phase === "WAIT_OR_BLOCKED_BY_PR_POLICY"
    )
      process.exitCode = 2;
    else if (!["PUBLISHED_VERIFIED", "READY_REVIEW_ONLY"].includes(state.phase))
      process.exitCode = 75;
  } catch (error) {
    const code = /^[A-Z][A-Z0-9_]+$/.test(error?.message ?? "")
      ? error.message
      : "INPUT_OR_TRANSPORT_UNAVAILABLE";
    console.error(
      JSON.stringify({
        phase: "BLOCKED",
        code,
        time: new Date().toISOString(),
        next: code.includes("UNCERTAIN")
          ? "RECONCILE_READ_ONLY_BEFORE_ANY_RETRY"
          : "CHECK_PINNED_HANDOFF_OR_PROTECTED_STATE",
        httpStatus: error?.status || undefined,
      }),
    );
    process.exitCode = 2;
  }
}
