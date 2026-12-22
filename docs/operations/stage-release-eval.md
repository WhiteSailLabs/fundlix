# Fundlix 发布预发：从候选包到三项评测数字

<!-- Release Stage runbook; no production deployment or credential setup. -->

这里记录手工预发操作。**构建绿灯、装得起来、发出真题，是三件不同的事。**
手册不创建测试权限、不改变发布门禁，也不自动分派。系统中已有且明确获准的 Stage
身份、启动器和 PostgreSQL 角色才能执行；仓库命令和手册都不替代授权。

## 先看证据，不从上一个版本继承结果

| 版本       | 固定候选与正式制品                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 同候选真实预发                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.9.0      | [正式版本的 `.github/release.json`](https://github.com/hpoenixf/fundlix/blob/v1.9.0/.github/release.json) 载明候选 `ab6d0f1360b173516a4c9effd8f3aceaebd55e20`、[制品 17338774731](https://github.com/hpoenixf/fundlix/actions/runs/50561400617/artifacts/17338774731)                                                                                                                                                                                                                                        | 已记录 **10 发出 / 10 同 Run 原答 / 10 开源 Eval 合格**。公开记录能证明这些结果，不说明当时具体由谁执行哪条命令。                                   |
| 2.0.0 候选 | [`a6a959b3ff83e63c49b698d911f5744aaf6f00b5`](https://github.com/hpoenixf/fundlix/commit/a6a959b3ff83e63c49b698d911f5744aaf6f00b5)，[Verify](https://github.com/hpoenixf/fundlix/actions/runs/50572711590)、[Compose](https://github.com/hpoenixf/fundlix/actions/runs/50572711581)、[Quickstart](https://github.com/hpoenixf/fundlix/actions/runs/50572711565) 均成功；[制品 17344063131](https://github.com/hpoenixf/fundlix/actions/runs/50572711565/artifacts/17344063131) 已核验，可干净安装并跑离线样例 | 本次候选核验时十题已冻结，尚无与它绑定的 Stage 执行记录：**0 已核实发出 / 0 原答 / 0 合格**。不能将已有演示服务、离线报告或 1.9 结果当作 2.0 预发。 |

2.0 候选识别值：tree `aaa222731843d42b4cbd1aba40bd2598a0002f56`，制品
外层 ZIP SHA-256 `cf6c7081a53a71836a6bfb2a63311b60256818a7af69e2788946f9271634e691`，
交给安装器的内层 tar SHA-256 `91bb445c7eda51a6faea174de91bd6fb41a1100b6b67ca76f0b637b3cac097b7`。
两者不可互换。下一版用当版的权威值，不从这张表复制旧哈希或状态。
2.0 不是等生产升级；当前缺的是同份候选接入独立 Stage 后的真实证据。

## 1. 固定版本，交接同一份归档与题目

1. 唯一发版操作员先从 GitHub 读回官方仓库的 `refs/heads/release/<version>` 与完整提交。
   确认由 **push** 触发的检查绑定此提交与此分支，不用 PR 的临时合并提交、`main` 或 `latest`。
   记录 Quickstart run/制品 ID、提交、tree、依赖锁 SHA、内外层归档摘要，以及已获准的
   Stage 项目/身份引用。有权限的下载者从该次 Actions 取包，不能拿源代码 ZIP 代替。
2. 使用经审阅的传输通道向预发用户的独立私有目录交接：内层
   `fundlix-linux-x64.tar.gz` 与 `SHA256SUMS`、同提交的审阅版 `install.sh`、冻结的
   `plan`、投影后的 `tasks.json`、`manifest.json`、`release-casebook.json`、原始
   `questions/` 及空的 `reports/`。若需要独立重验，另交完整题库和冻结请求。
   接收侧重算摘要，与官方元数据或独立留存的摘要对比，不能只信随包附带的校验文件。
   不传数据库、旧结果、凭据文件、生产配置或终端日志，不在聊天粘贴 Key、带签名的
   下载 URL、连接串、原答或整套预发文件。涉及外部贡献者的 PR 关闭或合并需另行逐条确认，
   不由本流程触发。
3. 题组固定为 3 道基础、3 道按种子抽取、4 道当版变更。锁定计划、题目 UTF-8 原字节、
   评分规则和对应 Run ID，不补题、不改种子，不把前一版的额度/答案/未知请求并入新批。
   只有冻结批次的十条进入本次分母。

在具备完整 Git 对象和公开 Eval 固定提交的发布者目录，使用已存在的工具。若已交付同一份冻结
批次，只验证，不重新生成或换 Run ID：

```sh
node "$FUNDLIX/scripts/release-preflight-plan.mjs" verify \
  "$FUNDLIX" "$PINNED_EVAL_SELECTOR" "$REQUEST" "$QUESTION_BANK" "$PLAN"

# 仅在首次生成时使用，NEW_PRIVATE_BATCH 必须不存在。
node "$FUNDLIX/scripts/release-preflight-plan.mjs" prepare-native \
  "$FUNDLIX" "$PINNED_EVAL_SELECTOR" "$REQUEST" "$QUESTION_BANK" "$PLAN" \
  "$NEW_PRIVATE_BATCH" "$FROZEN_RUN_PREFIX"
```

## 2. 先做无 Key 预检，再判断能否发题

在预发专用身份下创建新的非共享目录，不覆盖前一版安装。安装与离线冒烟无需 Key、SSO
跳过、模型或数据库；不得为了预检加载运行凭据。用受审的 Linux x64 Node 26.15.1
及归档所含依赖，不从 npm 临时重装另一个版本。下面变量均为本机绝对路径或审核记录中
的摘要，不含秘密。预检时不要 `set -x`。

```sh
( cd "$ASSET_DIR" && sha256sum --check --strict SHA256SUMS )
test "$(sha256sum "$ASSET_DIR/fundlix-linux-x64.tar.gz" | cut -d ' ' -f 1)" = "$EXPECTED_TAR_SHA"
test "$(sha256sum "$REVIEWED_INSTALLER" | cut -d ' ' -f 1)" = "$EXPECTED_INSTALLER_SHA"
test "$(node --version)" = v26.15.1
bash "$REVIEWED_INSTALLER" --version "v$VERSION" --prefix "$INSTALL_ROOT" --from-local "$ASSET_DIR"

APP="$INSTALL_ROOT/v$VERSION"
grep -Fx "version=$VERSION" "$APP/release.receipt"
grep -Fx "commit=$CANDIDATE_SHA" "$APP/release.receipt"
grep -Fx "tree=$CANDIDATE_TREE" "$APP/release.receipt"
test "$(sha256sum "$APP/package-lock.json" | cut -d ' ' -f 1)" = "$EXPECTED_LOCK_SHA"
"$APP/bin/fundlix" --version
"$APP/bin/fundlix" agent --case document-compare --output "$OFFLINE_SMOKE_DIR"
```

发题前还要由唯一操作员独立读回：

- 当前分支仍是同一提交，安装路径、归档和已获准的 Stage 启动器都绑定它；若现有启动器只批准旧版，
  停在预检，明确报告需要现有授权流程完成的新候选绑定位。不要改动旧 guard 来借用它的权限。
- 该 Stage 使用独立 PostgreSQL 项目/角色，与生产、旧版演示和定时任务隔开；非模型的
  Project 身份读回与数据库侧绑定一致。验证项目没有这十个 Run 的既有占位或未决请求。
  **查不到可信清单不等于空。** 不改生产配置、不借用生产 Key、不重启任何既有服务。
- 模型、阶段、用量上限、每题请求上限均符合现有许可。本例固定 **GPT-6.3 Astra / Responses、
  无 fallback、每题最多一次、新版独立上限 200 次**，不是要发 200 次。历史冻结计划的上限保持原值。本批只按十条冻结项
  串行执行；已生效的常设预发授权可继续使用，不逐题请示。候选或批次不在获准范围内则停在预检。凭据仅由原有受管机制在被批准的执行进程里注入；
  不用终端环境回显、不读取密钥本身、不从别的服务复用认证。来源、工具、权限拒绝及中断恢复另验；
  这组纯文本问题不证明真实工具链或生产部署已经通过。

在已有 Stage 管理进程的 **仅数据库身份** 下，可以用原生 CLI 核对项目绑定。
`EXPECTED_STAGE_PROJECT_ID` 取自独立的已审批预发记录，不从本条命令的输出反推。
这条检查只打印通过标记，不打印原始配置或连接串。此处没有可用的授权身份就停止。

```sh
set -o pipefail
"$APP/bin/fundlix" research project inspect --project "$PROJECT" |
  node -e '
    const p = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    if (!process.argv[1] || p.projectId !== process.argv[1] ||
        p.persistence !== "postgres@1" || p.config?.gateway?.model !== "gpt-6.3-astra" ||
        p.config?.openAIResponsesProfile !== "text-only-astra@1") process.exit(1);
    console.log("Stage Project binding matches");
  ' "$EXPECTED_STAGE_PROJECT_ID"
```

## 3. 唯一写入者、同一 Run 读原答、最后报四个数

**只有通过上节的现有 Stage 启动器，才执行发题。** 当前公开产品没有已部署的全自动选版本
与发题插件，不能把规划中的命令或下面的 CLI 参数说明当成部署或授权。使用同一冻结清单与
唯一预发写入者；已有原子独占和版本记录时复用它，不另起同批执行器。

启动器为每条已获准任务使用归档的原生 Research CLI，参数契约为 `run ask --project
PROJECT --run RUN_ID --question QUESTION_FILE --approve-provider --approve-data
--approve-cost`；可传相同批次的 `--eval-batch BATCH`。题目文件和 Run ID 只能来自冻结条目。
发送确认须来自现有受审执行路径，不能把占位、退出码或计费查询当“发出”。

- **明确未发、已发、未知要分开。** 任一步中断或结果未知，停止新分派并保留原 Run、占位及额度。
  禁止改 ID 补发、重复 `ask`，也不通过 `work` 补跑未知请求。
- 用同一份归档、同一 Project 与 Run ID 读已保存原答。读回路径保留 Stage 数据库权限但无需模型 Key，
  不重新调用模型。原答及机器记录留在该独立预发目录，不进 GitHub、PR 或聊天。
- 使用审阅且支持 `--casebook` 的公开 Fundlix Eval Observer，只评同一批已核验的原答。记录选题器和 Observer 各自的实际版本；选题器旧 pin 不一定包含 Observer。公开 `v0.5.0` 的 `integrations/observe.mjs` 支持 `--casebook`，不因此变更冻结的评分规则。
  无原答、源不一致、评分规则对不上，都不能算合格。阈值及其他启用的发布门禁以当版正式规则为准。

```sh
# 仅冷读已经存在的同一 Run。重定向到预发私有目录，不把原答打印到终端。
( umask 077; set -C; "$APP/bin/fundlix" research run report --project "$PROJECT" \
    --run "$ORIGINAL_RUN_ID" --eval-batch "$BATCH" > "$PRIVATE_NEW_CAPTURE_FILE" )

# 只读原答、评现有题。预检可用未发送批次的独立副本，预期十条 pending。
( umask 077; node "$PINNED_EVAL_OBSERVER/integrations/observe.mjs" once "$BATCH" \
    --casebook release-casebook.json > "$PRIVATE_OBSERVER_STATUS" )

# RESULT_ROWS 来自同批的受审运行状态、同 Run 原答和已冻结评分；不靠退出码填表。
node "$FUNDLIX/scripts/release-scope-notes.mjs" report "$PLAN" "$RESULT_ROWS"
```

按同一批次报告 **发出 / 原答 / 合格 / 未知**。每题拿到同一 Run 的原答就立即评分。分母固定为十题，缺答也保留。受管验收允许 10/10/10/0，或仅一题因回答质量失分的 10/10/9/0。运行时故障须修复复验，不能抵作质量扣分。每版累计上限 200 次，低分不补发，未知只回读。真实预发和当版已有门禁满足后，仍由唯一发布者按 [正式发布工作流](../release-workflow.md)
处理发布元数据、tag/Release 与回合并；生产由所有者另发一条 [部署 Issue](../release-workflow.md#production-server-rollout-after-a-stable-release)，自动预检并交接，无需再次放行。
选题与合约字段见[发布前检查](../release-preflight-plan.md)。

## English quick reference

Confirm the exact release branch commit and official CI artifact. Transfer the checksum-verified
archive and frozen 3+3+4 batch to a fresh, access-controlled Stage location. Install from local
files and run the offline demo without a model key. The existing authorized launcher must bind
the same candidate, existing Stage-only managed identity, and isolated PostgreSQL project before
the sole operator submits anything. Never replay an unknown dispatch. Read the original from the
same Run, grade immediately with pinned public Eval, and report **sent / originals / passed / unknown**.
The managed batch needs ten sends, ten originals, zero unknowns and a healthy runtime. Nine passes
suffice only for a single answer-quality miss. Never retry a low score. The cap is 200 requests per version. Neither
an earlier release's score nor a synthetic rehearsal qualifies a candidate. Production is out of scope.
