# 正式开源发布 adapter

这是现有受保护的 GitHub Publisher 的调用方，不是第二套发布程序。它从已核过的 Stage handoff（仓库、候选、归档）和上游生成的 review-only intent 取参数。版本、仓库、GitHub account、归档 ID 和 SHA 不需要另填；也不要求长期 token 或修改仓库设置。

```sh
node --test publish-release.test.mjs
node publish-release.mjs "$HANDOFF" "$REVIEW_INTENT" "$README_EN" "$README_ZH"
```

单独运行 CLI 只读。即使已知 fingerprint，`--apply` 和 `--resume-run` 也会在连接 GitHub 前返回 `TRUSTED_STAGE_VERIFIER_REQUIRED`。写入只能由受管入口注入可信 verifier，不允许通过命令行、环境变量或候选文件临时注册 verifier：

```js
const params = await publicationInputs({ handoff, review, readmes }, trustedOwnerApi);
await reconcile(
  { ...params, approval: verifiedStage.reviewFingerprint,
    stageBinding: { planSha256, observerRevision, resultSha256, policyId } },
  { api: trustedOwnerApi, publicAsset: anonymousGithubDownload, verifyStage: managedStageVerifier },
);
```

受管 verifier 独立读取或验签已经存在的 Stage 证据，返回已验证的 `repo/repositoryId/version/branch/candidate/artifactId/archiveSha256/planSha256/observerRevision/resultSha256/policyId/reviewFingerprint`，以及 `releaseEligible` 和 `counts.{sent,originals,qualified,unknown}`。它不读取上游 review 决定是否合格，不能只回显参数或把本地重新计算的摘要当成来源证明。应用原有发版判定，不新增人审或签名门槛。如 qualification 来源不明、摘要/版本不匹配、发出或原答不满十、unknown 未清空、或资格在合并之前撤回，都不合入。

输入是上游输出，不是额外的确认轮次：

- `HANDOFF`: `candidate.{repo,version,branch,sha}` 和 `artifact.{id,headSha,tarSha256}`，可有仓库数字 ID。没有则通过 GitHub 仓库信息读取，写入前复核候选 artifact。发布后只读验收不依赖临时 artifact 仍存在。
- `REVIEW_INTENT`: 已完成 Stage 原始 Run/Eval 的审核产物，`publish:false`，没有占位。adapter 不接触答案文本、用量回执、私有日志、模型或生产凭证；真实测评证据由受管 Stage verifier 核验。这个 adapter 必须由已获授权的发布入口调用，不自行批准。
- 双语 README 是最终建议稿。保留候选的全部正文，仅滚动各自的三个近期版本链接。

用已登录且能代表仓库 owner 的现有 `gh` 身份。先检查候选、exact artifact、README、已有 tag/PR；随后 CAS 创建该版本的专属发布提交，必要时创建一个同仓 PR，等待可合并后只用该提交 SHA 合并。旧版 source、评测批次、其他贡献者 PR、生产和 npm 都不会被触及。受保护的 GitHub Actions 对精确 merge SHA 执行其原有检查，并且独占创建 tag / release / assets 的权限。此 adapter 从不直接写三者。没有已认证的 owner 身份时不做远端动作；GitHub 拒绝时不切身份或跳过保护。

远端已完成时它只读。它用实际 tag 指向、精确发布正文、发布资产摘要以及无认证下载逐字节验证两份产物。并发入口复用同一版本的远端 PR 和分支；另一份内容无法占用这组绑定。收到未知写结果先读回，不重复提交；模板、目标或产物不一致时停住。仅对同一 `release.yml` 的首个被取消或超时 Run，受管入口按原权限传 `recoveryRun` 且通过同样的 Stage 核验才会原地重启，不修其他工作流、不移动标签。

JSON 行带 `phase/code/time/next`。终态 `PUBLISHED_VERIFIED` 才可以报告正式发版；`READY_REVIEW_ONLY` 不是发布。两者退出 0，等待退出 75，阻塞退出 2。推荐入口保留输入和 fingerprint，对 75 从同一 handoff 继续观察；不应把两个版本的写入并行交给同一个发布者。main 回合、npm 和部署是独立下游。

## Dot 现有 GitHub 连接的能力差异

当前 Dot 没有可用的 GitHub CLI owner 会话，不能直接调用上面的默认入口。可在 Dot 自动化入口给 `publicationInputs` / `reconcile` 注入已有 owner connector 的传输：

- 只读：已验证 GitHub Fetch 的精确 refs、releases/tags、releases/latest、资产元数据、带 head/base 的 PR、compare、独立 workflow 和 run。文件使用 connector 的 base64 文件读取；身份用现有 authenticated login 与仓库 owner 元数据。单 artifact 路由改为按 `fundlix-release-linux-x64-<candidate>` 查询 artifact 集合，再严格按数字 ID 取唯一结果。workflow runs 路由改为仓库级 `actions/runs?event=push&head_sha=<merge>`，再严格筛选对应 Publisher workflow ID。
- 写入：connector 未暴露 GraphQL；等效实现为从冻结候选树创建仅三处变更的新 tree 和单父 commit，然后使用带 expected SHA、非强制的独占发布分支更新。创建同仓 PR 后，带 expected head SHA 合并。任何失败读回，不借用新的身份和权限。
- 没有公开发行资产的匿名二进制下载接口，也没有全量 rerun；不能用 artifact 下载（权限读取）冒充匿名 Release 下载，也不能将单 job 重跑冒充整个 Publisher 恢复。若没有可访问的匿名下载执行面，将结果明确保留为待公开字节验证。 
