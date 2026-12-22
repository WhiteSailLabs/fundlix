# 预发真测：一个已登记的入口，每版复用

由**现有的单一预发执行器**承载，不新建账号、模型来源、签名服务或发布门禁。发布任务下载并核对本次 GitHub Actions 的正式产物，冻结本版 3+3+4 题，写出来自受管渠道的不可变工作目录和 `bundle.json`。受管 CI 入站处理器在准备好这些文件后直接运行下面一条命令，不传版本、题目、Run ID、模型、Project 或密钥：

```sh
FUNDLIX_STAGE_CONFIG="$MANAGED_STAGE_CONFIG" python3 -B scripts/fundlix-stage/stage_run.py "$INCOMING_BUNDLE"
```

由已有的受管执行环境设置 `FUNDLIX_STAGE_CONFIG`；未设置则立即报 `STAGE_CONFIGURATION_MISSING`。不从发行材料猜测目录，也不需要发布者逐版选择。配置在主机上一次登记，可随时更换受管路径；不随发行包走，不能由来自 PR 的内容生成。这一补丁本身不会在公共仓库添加能动用预发身份的 self-hosted runner，不会自建 webhook。**线上接线**仍须由已有的受信 CI → Stage 传递器交真实文件，并用既有 Stage 管理能力完成以下接口；若不存在，单独报告具体缺口，不宣称已部署。

### 只做预检，不发题

已登记的受管入口可以先核对正式候选、固定题单、预算、评分器代码与真实预发 Project，再停在发题之前。使用同一受管配置和不可变入站包；不传版本号、模型、Project 或密钥：

```sh
FUNDLIX_STAGE_CONFIG="$MANAGED_STAGE_CONFIG" python3 -B scripts/fundlix-stage/stage_run.py --preflight-only "$INCOMING_BUNDLE"
```

- 退出 0 且末行 `STAGE_PREFLIGHT_READ_ONLY_OK` 仅证明这一轮只读检查通过，不是发题、资格验收或发布许可；末行给出版本、候选提交和计划摘要，明确 `releaseEligible=false`、`attemptedThisInvocation=0`。真实执行仍走原有受管入口，重新核对当时状态。
- 预检复用原 `prepare` 与只读 Project 检查。原准备助手仍可刷新带本次 nonce 的 PG 库存观察，补建缺失的空报告目录；不运行评分器、不回取或写入原答、不领取批次、不写发题流水，也不请求用于发题的模型 Key。
- 退出 3 表示同批已有记录或未知 Run，只能沿原 Run 冷读；退出 2 表示具体检查失败。无受信配置不会继续，不从候选包补配置，也不把缺失库存当成未发送。

### 一次配置、三条既有权限边界

- `inbox`、`control`、`projectPath`：受信入站根目录、Stage 私有持久控制目录、固定 Stage Project。各版 inbox 子目录下含 `bundle.json`，其 `files` 路径相对同目录。目标策略沿用 `stage-target.json`，不重复配置 Project ID。控制目录 0700、配置文件 0600；已获准的项目路径不要指向任何生产资源。使用规范绝对路径，不跟随链接。固定配置和程序应在候选及 PR 作者无法修改的受管目录。
- `installs`、`evaluators`：分别按候选 Git SHA 及独立的公开 observer Git revision 登记的只读安装根目录。前者含 `<sha>/bin/fundlix`，后者含 `<observerRevision>/integrations/observe.mjs` 与它的同 revision 依赖。**冻结选择器的 evalSha 不是评分器版本**。不能假定 npm 精简包自带 observer；`observerRevision`、`observerFiles`、`node` 随受管发行登记。示例配置见同目录下脚本的 `config.example.json`。
- `prepare BUNDLE`：已经批准的 Stage 受管预检。检查 release ref、CI、安装的精确候选、PG Project 和角色隔离、独立预算以及模型配置；由真实持久 PG 扫描十条原 Run，不将“没查到可信清单”当成未发送。把现有 `fundlix.stage-observation/v1` 写入 control，原子更新，15 分钟时效。本入口会重复校验冻结哈希、权限、有效时间、projectId 及模型，并核对 observer 四模块摘要。不得用固定 `return 0` 或复制测试观察替代预检。无法连接时，发生在 ask 之前，本次尝试 0。
- `submit CLI research run ask ...`：只由已有单一预发受管启动器执行，用它既有的受限模型和 PG 角色、原子逐 Run 预留、每题最多一次、每个版本按冻结计划独立计次、不可超出一次登记的 versionBudget（当前授权 200）；每批十题，顺序送达。不能把此接口直接接成任意命令执行。白名单精确候选/命令/Project/Run，拒绝任意用户参数；启动器对未获准的主体必须拒绝。外层本地排他不是多主机分布式调度的替代。
- `read CLI research project inspect|run report ...`：原有只读受管身份，不带 provider 权限；仅同 Project、原 Run 取回原答。子进程不继承操作者的环境变量；凭据由既有角色内交付。观察器本身不调用模型，不拿凭据。
- `readTimeout`、`askTimeout`：每一阶段有界，单位秒。没有固定某个 release 版本、题目、目录、凭据值。当前版本的选题词法和所支持版本号沿用发布规划器（稳定 X.Y.Z，每段 1–9 个数字，无前导零；不是在这里新增预发布 SemVer 策略）。

### 状态与防重

每个命令输出 JSON Lines：阶段、开始/结束 UTC、耗时、阶段超时和下一步；只报告本版分母、发出/原答/合格及未知数，不输出题目、答案、绝对私有路径、密钥或命令行原文。退出码 0 仅表示整批完成观察，**不等于发布批准**；3 等待原 Run 或另一执行器，2 是需修复的具体阻塞。

| code | 意义 |
| --- | --- |
| STAGE_CONFIGURATION_MISSING | 缺少固定登记，不是连接超时；未联系 Stage。 |
| STAGE_VERSION_BUDGET_MISMATCH | 冻结计划与受管登记不一致，只输出 `frozenVersionBudget`、`registeredVersionBudget`，本次尝试 0。不改冻结计划、不接管、不发题。 |
| STAGE_CONNECT_TIMED_OUT | 本次预检连接超时，本次尝试 0；与历史 Run 是否发过分开。 |
| OBSERVER_REPORT_DIRECTORY_MISSING / OBSERVER_REPORT_DIRECTORY_UNSAFE | 输出目录缺失（受管 prepare 没有正确初始化）或不是 Stage 用户的 0700 普通目录；不发题。 |
| OBSERVER_PROCESS_FAILED / OBSERVER_PROTOCOL_INVALID | 已固定的开源 Eval 进程未成功运行，或未返回有效观察协议；不转发原始 stderr。 |
| ACTIVE_EXECUTOR | 现有受管角色正处理一次事件；不再启动另一批。 |
| ASK_TIMEOUT_RESULT_UNKNOWN / SUBMISSION_UNKNOWN | 远端可能已经收到；立刻停止新分派，绝不换 Run 或重送。 |
| PRE_NATIVE_REFUSAL_NEEDS_FRESH_PG | 受管凭据桥明确拒绝且证实这条 intent 未启动 native。先保留 UNKNOWN；下一次重新核验同一 Run 的 PG 后才确定能否继续。 |
| KNOWN_UNSENT_RECOVERY_LIMIT | 已证实两次均未启动 native，发出仍为 0；停止，修受管凭据通道，不自动重复。 |
| SENT_AWAITING_ORIGINAL | 已有同 Run 发送证据，原答还没回来；只读同 Run。 |
| BATCH_OBSERVED | 完成 10 项观察；合格数可能不是 10。须按既有发布流程比对。 |

每个版本只有一个原子 batch claim；每次 ask 之前持久化最小 intent，宕机也不会将未知抹为“未发”。重复 CI 通知只走冷读路径。已确认发出数是下界；有不能判断的请求时 `sent:null`，不报假零、不补问。新版本独立预算；同一注册 Stage 下不同版本也共用一处有界并发，不能无限并行。已经发出或状态未知的 Run 一律只冷读；保留一份不可变的同版 claim。若模型已回但 Eval 中断，恢复时先在原 Run、原题、原 rubric 上重评，绝不重新问。对剩余题，只有同时满足“同一执行器拥有原 claim、完整绑定一致、所有曾尝试题已取得可信原答、已有答案与 PG 相符、当前 PG 独立确认剩余各条未发、本地没有该 Run 的 intent/报告”时，才能从原 claim 续跑其余条目。否则返回 RESUME_NOT_PROVEN_SAFE 或 PREEXISTING_CLAIM_READ_ONLY。旧版 claim 没有本执行器的 owner 标记，始终只读。

新计划默认每版 200；预发执行器的私有配置和主机固定助手的私有配置一次登记相同的 `versionBudget: 200`。两边都必须与计划精确相同，不一致先修受管登记，不重冻已发布的历史。过去冻结为 100 的批次仍能离线核验；若有真实续跑需求，保留原计划并只使用与之匹配、已获准的旧登记。200 是每版独立上限，不是要发 200 道题；仍只执行本版冻结的十题，每个 Run 最多一次，跨版本仍受 Stage 的同一并发边界约束。

终态/等待状态给出 `inventoryKey`、`observerKey` 和 `observerRevision`。持久 `control/inventory-<inventoryKey>.json` 为 `fundlix-stage-dispatch-inventory@1`：candidateSha、planSha256 和十条 {caseId,runId,dispatch}（sent/not-sent/unknown）；`control/observer-<observerKey>.json` 是开源 Eval 的原生观察状态。都为 0600 内容寻址不可变文件。后续发布侧将它们、同批原答/评分和冻结计划交到 case-results adapter，再交原生 releaseCounts；不可用计数摘要、退出码或 HTTP 绿替代原答。

执行入口不生成临时脚本，不清理真实批次。临时演练只复制冻结题单并使用合成答案，退出即清理自己的临时目录。**不删除**持久 claim、intent/unknown、原 Run、私有原答和评分、任何历史版本证据。

### 无模型回归

```sh
(cd scripts/fundlix-stage && python3 -B -m unittest -q test_stage_handoff test_stage_run)
python3 -B scripts/fundlix-stage/rehearse_observer.py \
  --node "$NODE" --observer "$VERIFIED_EVAL_SRC/integrations/observe.mjs" \
  --frozen "$COPYABLE_PUBLIC_FROZEN_INPUTS" --workspace "$PRIVATE_WORK_DIR"
```

Python 标准库；既有签名交接合成测试另用 cryptography。模拟测试不使用真实凭据；覆盖错目标、篡改、重复事件、独立版本和中英文/其他合法问题、并发、超时、已发待答、单题不合格、去重和机器接口。公开 observer 演练：初始十项 pending，一条合成原答为 fail，改 Run 后 unscored。全是工程资格证据，不计任何版真实题数。


仅当可信受管写入程序的凭据桥明确拒绝、且在 native 子进程调用之前，才会发出候选、原 Run 和随机 attempt 的否定证明。证明与之前落盘的同一 intent 绑定；不能来自 CLI 原答、原始 stderr、退出码或模型用量。下一次预检必须绑定全新预检 nonce，独立地确认同一 Project/Run 的 PG/准入确实未发，开源观察仍是 pending、没有报告，且原 claim 不变。最多开放一次同 Run 的恢复机会；保留历史 intent，不补题、不换 ID。超时、崩溃、缺失/错绑证明、旧预检皆仍为 UNKNOWN。若 PG 或已有报告显示可能存在相反事实，保存冲突，后续空查询也不得重新发这一题。
