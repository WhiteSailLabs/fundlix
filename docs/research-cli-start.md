# Fundlix: offline or live CLI

## 快速开始

**Your own PDF / 自己的 PDF：** [Inspect one local file before live submission / 先离线核对一份文件](#first-pdf).

**离线试用，不用 Key：** `npm run agent -- --case document-compare` 运行内置案例。旧的演示 `--live` 仍然拒绝真实请求。

**发一个真实问题：** 先用已获授权的 OpenAI 账户，通过现有环境配置或密钥管理器提供 `ETF_OPENAI_API_KEY`。不要把 Key 贴进题目、命令参数、配置或 Git。请选择当前 API Project 有权访问的模型。公开示例固定为 [GPT-5.4 mini 的 Responses 快照](https://developers.openai.com/api/docs/models/gpt-5.4-mini)；公开文档不保证你的 Key 有权限。如果使用 PostgreSQL，请沿用[已有配置](hosted-project-postgres.md)。

```sh
npm run research -- project init --project ./runs/real-cli --config fixtures/research-cli-live-public-model.json
printf '%s\n' '用一句话说说假设与结论有什么区别。' > question.txt
npm run research -- run ask --project ./runs/real-cli --run live-first --question question.txt \
  --approve-provider --approve-data --approve-cost
```

如果要自定义，复制示例 JSON 到自己的配置目录，不写 Key。允许的两组配置是：

| 项目类型                       | `openAIResponsesProfile` | `gateway.model`           |
| ------------------------------ | ------------------------ | ------------------------- |
| 公开快照（新建项目显式选用）   | `text-only-pinned@1`     | `gpt-5.4-mini-2026-03-17` |
| Astra 验收（新建项目显式选用） | `text-only-astra@1`      | `gpt-6.3-astra`           |

Astra 使用官方模型 ID，不声称锁定不可变快照；使用 `fixtures/research-cli-live-astra.json`，要求现有获授权的 API 项目本身有模型权限。CLI 校验响应的模型 ID 与该路线一致，不能使用 Terra 或其他模型替代。
| 原有 Terra 入口 | `text-only@1` | `gpt-6.1-terra` |

保留官方 Responses 地址与 `ETF_OPENAI_API_KEY` 变量名。最稳妥的是在 [OpenAI Platform](https://platform.openai.com/) 选中同一个 API Project，确认它有此快照的权限；文档列出模型与当前账户能调用是两回事。若服务商拒绝，先查看并保留原 Run，不会退回别的模型。固定快照必须与响应的模型 ID 完全一致，不能改成短别名。

项目只初始化一次。若不确定真实 CLI 有没有拿到配置，可选：在同一执行身份下运行 `npm run research -- run preflight --project ./runs/real-cli`：它不发题、不创建 Run、不访问模型，也不会显示 Key。通过只表示本机 Project 与绑定的格式符合要求，不代表账户有模型权限。普通终端不会继承 Workbench 登录或服务进程的密钥。三个参数分别同意使用配置中的提供方、发出这道题以及最多一次受限模型请求。不传 PDF、不启工具、不回落到假答案；用量没返回就视为未知，不记成零。失败或超时后别换 ID 重试同一问，先用 `run inspect` 和 `run report` 查看原 Run（不调用模型）。

**使用预构建的 Linux 归档：** 在解包后的根目录运行 `npm run research -- --help`。沿用上文随包配置时，将路径改为 `dist/fixtures/research-cli-live-public-model.json`。有自己的现金流输入文件时，可执行 `npm run wealth:cashfloor -- --input FILE --json`，不需要模型或数据库。

## English

`npm run agent -- --case document-compare` uses a fixture and needs no key. The commands above use one explicit [GPT-5.4 mini Responses snapshot](https://developers.openai.com/api/docs/models/gpt-5.4-mini) on a new text-only Project. Use the exact model from the table; choose it only if the same provider project/key can access it. The existing Terra profile is unchanged. Use your own authorized `ETF_OPENAI_API_KEY` through the environment or a secret manager, not in a question, argument, configuration file or Git. The three flags explicitly authorize the provider, the question data and one bounded request. A failed or ambiguous request never falls back to a fixture. Inspect or reopen the same Run instead of submitting it again. The existing explicit `run submit` / `run work` workflow is unchanged.

**Using the prebuilt Linux archive:** Run `npm run research -- --help` from the extracted directory. For the bundled configuration above, use `dist/fixtures/research-cli-live-public-model.json`. To run a cash-floor calculation from your own input file, use `npm run wealth:cashfloor -- --input FILE --json`. It needs no model or database.

<a id="first-pdf"></a>
### First PDF without a key / 首份 PDF 先不发请求

You can register one trusted, text-layer PDF from an **empty directory** with the published npm CLI. No source checkout, server, Docker, PostgreSQL or model key. The online installation downloads software; the rehearsal afterward reads local files and does not dispatch a model. It produces a queued Run, **not a research answer**.

在空目录安装下列固定版本即可；不用下载整套 Linux 归档。安装和获取合成样本需要联网，但选文件、排队和回读都是本地操作。演练不会给出基金结论、生成报告或验证发行方身份。

```sh
npm install --ignore-scripts --omit=optional --no-audit --no-fund --save-exact @fundlix/cli@2.0.2
cli() { ./node_modules/.bin/fundlix research "$@"; }
```

Pick **one** trusted local PDF and set `PDF` to its path (not a folder, URL or glob). For a reproducible public example, use this fictional Orion document. / 自己的可信文件只需设定 `PDF` 路径，不要上传。也可以用下面的合成样例，先核对文件字节：

```sh
curl -fsSL 'https://raw.githubusercontent.com/hpoenixf/fundlix/1e97941ac407b553351dd5ded198ec7cadec2584/fixtures/financial-report/orion-fy2025.pdf' -o orion.pdf &&
  node -e 'const b=require("node:fs").readFileSync("orion.pdf");if(require("node:crypto").hash("sha256",b)!=="03ca994eb0da2af67e49fcee1fa15aea639efb0c7b8fe803128361727999d0c0")throw Error("Unexpected PDF bytes")' &&
  PDF="$PWD/orion.pdf"
```

**Already using the verified [v2.0.4 Linux x64 archive](https://github.com/hpoenixf/fundlix/releases/tag/v2.0.4)?** Skip the install and download. From its extracted root with Node 26.15.1, set `cli() { node dist/src/research-cli.mjs "$@"; }` and `PDF="$PWD/dist/fixtures/financial-report/orion-fy2025.pdf"`. Both routes use the same steps below. / 已有校验过的归档可直接走同一套演练，不需要再安装 npm 包。

```sh
(
  set -eu
  umask 077
  mkdir first-pdf
  cp "${PDF:?Set PDF to one trusted local file}" first-pdf/source.pdf
  printf '%s\n' '["first-pdf/source.pdf"]' > first-pdf/files.json
  printf '%s\n' 'What is disclosed? Cite the physical PDF page. If undisclosed, say so.' > first-pdf/question.txt
  cat > first-pdf/config.json <<'JSON'
{"schemaVersion":"research-project@1","gateway":{"mode":"fixture","provider":"fixture","protocol":"fixture@1","model":"offline"},"capabilities":["report","pdf"],"limits":{"maxRounds":20,"maxTools":32,"timeoutMs":300000,"model":24,"tool":40}}
JSON
  cli project init --project first-pdf/project --config first-pdf/config.json
  cli source import --project first-pdf/project --files first-pdf/files.json > first-pdf/import.json
  manifest=$(node -p 'require("./first-pdf/import.json").manifestSha256')
  cli source list --project first-pdf/project --manifest "$manifest" > first-pdf/list.json
  cli run submit --project first-pdf/project --run pdf-dry --question first-pdf/question.txt --manifest "$manifest"
  cli run inspect --project first-pdf/project --run pdf-dry > first-pdf/inspect.json
  node - <<'JS'
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const read = name => JSON.parse(readFileSync('first-pdf/' + name));
const { manifestSha256, manifest: { files } } = read('list.json');
const run = read('inspect.json');
assert.equal(files.length, 1);
assert.equal(files[0].kind, 'pdf');
assert.equal(files[0].originalSha256, require('node:crypto').hash('sha256', readFileSync('first-pdf/source.pdf')));
assert.equal(manifestSha256, read('import.json').manifestSha256);
assert.equal(run.sourceManifestSha256, manifestSha256);
assert.equal(run.runId, 'pdf-dry');
assert.equal(run.phase, 'ready');
assert.equal(run.run.rootUsage.model, 0);
console.log('One local PDF bound to the queued Run; zero model calls. No answer yet.');
JS
)
```

Maintainer replay (Linux, Node 24.24.0, published `@fundlix/cli@2.0.2`, optional Data omitted): one original PDF, a matching manifest in a separate `run inspect` process, zero model calls. Reading a report at this point exited 1 with `PROJECT_REPORT_NOT_READY`. This is not an independent-user timing or a live PDF-answer test. / 这是实际 npm 安装包的本地回放，不是初访用户五分钟完成研究的证据。

The list must show exactly one `pdf` and its `originalSha256`. The manifest hash identifies the frozen selection, not the issuer. `run inspect` should show the same `sourceManifestSha256` and `rootUsage.model: 0`; `ready` is not answered. A second PDF is rejected (`PROJECT_SOURCE_LIMIT_PDFS`). Running `work` on this offline project refuses (`CLI_LIVE_WORK_REQUIRED`); attempting to read a report now returns `PROJECT_REPORT_NOT_READY`. / 清单应只列出一份 PDF 和原文件摘要；清单摘要绑定所选文件，不验证发行方身份。检查 Run 上的 `sourceManifestSha256` 一致、模型用量为 0；`ready` 不是已作答。两份 PDF 会被拒绝；演练项目不能 `work`，此时也没有可读报告。

**Real research is a separate decision / 真实研究要另行确认。** Use a new project with the [authorized provider configuration](research-project.md#run-with-an-authorized-real-provider), capability `pdf`, and a fresh manifest imported into that project. Check the exact question and file, provider/model, execution limits and provider pricing before granting the three approvals. The execution limits do not cap a currency amount. Use the documented `run submit` then `run work` route; `run ask` above does not attach files. After publication, `run report` or the loopback `report serve` reads the same Run, without asking the model again. If a request may already have gone out, inspect the original Run; do not create a new ID to retry.

新建获授权的真实项目，启用 `pdf` 并在新项目重建文件清单。确认题目、所选文件、模型和提供方、执行次数及计费后，再显式批准并按文档使用 `run submit`、`run work`。次数不是金额上限；上面的 `run ask` 不带文件。报告发布后，用同一 Run 的 `run report` 或本地 `report serve` 回查，不再发模型。无法确认请求是否已发出时，先查原 Run，不换 ID 重试。扫描件应使用[单页图像流程](selected-pdf-page.md)，不属于本例。

### 原答发布后自动交给 Fundlix Eval（可选）

在 [Fundlix Eval](https://github.com/hpoenixf/fundlix-eval) 中先为新的十题建立私有 v2 批次，并在独立终端运行 `node integrations/observe.mjs watch "$batch"`。使用清单中的 Run ID 与对应题面文件，在原来的 `run ask` 或 `run work` 命令末尾加 `--eval-batch "$batch"`。一旦有已发布原答，CLI 会原子写入清单对应的位置，由 Eval 单独评分；不等待评分，也不查用量。不要把报告目录提交到 Git。

已经运行过的题不要重新提问。用下面的只读命令补交同一 Run 的原答：

```sh
npm run research -- run report --project "$project" --run "$run" --eval-batch "$batch"
```

目录须属于当前操作者且仅限本人访问，Run 和实际题面必须与发题前的清单一致。如转交失败，CLI 原答及其状态不变，原因写入 stderr。本入口不会启用在线 Judge。

Run `run preflight` under the same identity to check the environment binding before submitting a question. It creates no Run, makes no model request and cannot verify provider authorization or a key supplied through stdin.
