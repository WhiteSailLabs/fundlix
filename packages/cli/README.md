# Fundlix CLI

## Install by version / 按版本安装

Once the version is public, install it from an empty directory. The initial
install fetches public npm dependencies; the demo itself needs no model key,
server or database. Supported Node releases start at 22.23.2, 24.12.0 and
26.15.1 within those major versions.

版本正式发布后可从空目录安装。首次安装下载公开 npm 依赖；离线演示不需要
模型密钥、服务端或数据库。Node 支持 22.23.2、24.12.0、26.15.1 起的对应大版本。

```sh
cli_version="$(npm view @fundlix/cli dist-tags.latest)" # @pack-version
npm exec --yes --ignore-scripts --package="@fundlix/cli@${cli_version}" -- fundlix demo
npm install -g --ignore-scripts "@fundlix/cli@${cli_version}"
fundlix --version
fundlix doctor
```

In the source guide the first line looks up the published stable CLI. The guide inside a tarball pins that package’s own version, including prereleases; this is not the server version. Save the chosen value to reproduce a run.
源码指南第一行查询 npm 上的稳定 CLI 版本；安装包里的同一行固定为该包自身版本（含预发布版本），不是服务端版本。保留这个值即可复现。

## Find an offline example / 查找离线示例

After installation, list the example IDs in the JSON `cases` array. Pick
`document-compare` to compare synthetic documents offline. This example
needs no API key, database or model.

安装后，第一条命令会列出示例 ID，结果在 JSON 的 `cases` 数组中。
从中选取 `document-compare`，用第二条命令离线比较合成文档。
这个示例无需 API 密钥、数据库或模型。

```sh
fundlix demo --list
fundlix demo --case document-compare
```

### How many months can I take off work? / 转型空窗能留几个月？

```sh
fundlix demo --case career-break
```

This fictional household has CNY 60,000 in cash, needs CNY 6,000 a month to live,
and wants to keep at least CNY 30,000. It can miss at most CNY 12,000 of retirement
savings. Read `maxMonths` first: **4 months**. Month 5 still meets the cash floor,
but five missed deposits of CNY 3,000 total CNY 15,000. See `firstFailure.failed`
and the month-by-month `trials`. The calculation assumes zero returns and inflation.

这个合成家庭的现金有 6 万元，每月净生活费 6,000 元，现金底线是 3 万元；它还希望
少存的养老金不超过 1.2 万元。答案是 **4 个月**。第 5 个月现金还剩 3 万元，
但养老少存了 1.5 万元，先触线的是养老储蓄，不是生活费。先看 `maxMonths`，
再看 `firstFailure` 和逐月明细 `trials`。`Cents` 表示分，`Cny` 表示元。

No key, live model, or personal data. The command prints JSON without writing a Run.
Redirect stdout to save it. 没有模型调用，不读取个人账本；可将输出重定向到文件。
If your installed version does not list `career-break` in `demo --list`, it predates this example.

## Try a reviewed local tarball / 试用本地验收包

Point `FUNDLIX_CLI_TARBALL` at the reviewed file. 先把这个变量设为已核对的本地包绝对路径，不从 npm 选择候选包。

```sh
: "${FUNDLIX_CLI_TARBALL:?Set this to the absolute path of the .tgz file you reviewed}"
npm exec --yes --ignore-scripts --package="$FUNDLIX_CLI_TARBALL" -- fundlix demo
npm install -g --ignore-scripts "$FUNDLIX_CLI_TARBALL"
```

## Research / 研究项目

`init` creates a local project using the bundled OpenAI Responses profile.
Use `--config FILE` to supply your own supported profile. Creating a project,
listing Run IDs, reading a saved answer and exporting it require no model call.

**Only run the ask example if you approve a paid request.** Set
`ETF_OPENAI_API_KEY` through your environment or secret manager. The three
flags authorize the provider, sending the question, and the configured cost.
Use a fresh Run ID for each new question. After a timeout inspect the original
Run before considering another request.

默认配置使用 OpenAI Responses。只有下方的 `ask` 会提交问题并可能产生费用。
请通过环境变量或密钥管理器设置密钥。三个授权参数分别确认使用提供方、发送问题、
承担配置范围内的费用。每个新问题使用新的 Run ID，超时后请先检查原记录。

```sh
fundlix init --project ./study
printf '%s' '什么是单位净值？' | fundlix ask --project ./study --run first --question - \
  --approve-provider --approve-data --approve-cost
fundlix runs --project ./study
fundlix report --project ./study --run first
fundlix export first nav-definition 1 1 --project ./study > first.answers.json
```

Questions accept a UTF-8 file or pipe up to 16,000 bytes. With `--key-stdin`,
supply the question as a file. Research commands write JSON to stdout.
A nonzero exit signals failure. Check the saved Run status before using an
answer. Export requires a completed, published, unchanged answer. Keep the
Run ID alongside the Eval file. Use `fundlix research --help` for advanced options.

问题文件或管道输入上限为 16,000 字节，编码为 UTF-8。密钥走标准输入时，
问题必须从文件读取。研究命令将 JSON 写到标准输出，失败时返回非零退出码。
导出只接受已完成、已发布且摘要一致的原答。Eval 文件需另存对应的 Run ID。

## JSON errors for scripts / 脚本读取 JSON 错误

Add a trailing `--json` to `init`, `ask`, `runs`, `report`, `data`, `read`,
`export` or `doctor` to opt in. Success output is unchanged. On failure, stdout
is empty and the CLI writes one JSON line to stderr with schema
`fundlix-cli-error@1`. Node.js can also print its own runtime warnings, so find
the error by its schema rather than parsing all of stderr as JSON.
`invalid_usage` exits 2 for rejected arguments; `execution_failed` exits 1
for an operation that did not succeed, such as a missing saved report. The
error omits raw diagnostics, local paths and credentials. For `ask`, an
execution failure does not mean a request was never sent; read back the
same Run before retrying. Default errors and the advanced `research` and
`demo` commands retain their existing behavior.

上述命令在末尾加 `--json` 后，成功输出不变，失败时标准输出为空，CLI 向标准错误
写一行 JSON。Node.js 可能另外打印运行时警告，请按 schema 识别 CLI 的错误行，
不要把整个标准错误流当作单个 JSON。参数错误为 `invalid_usage`（退出码 2），执行或读回失败为
`execution_failed`（退出码 1）。`ask` 失败不代表没发出请求；重试前先检查
原 Run。不加参数以及原有 `research`、`demo` 的行为不变。

```sh
fundlix read 00000000-0000-0000-0000-000000000000 --json
# stderr: {"schema":"fundlix-cli-error@1","kind":"execution_failed","message":"Command failed. Check local inputs or the saved Run before retrying."}
```

## Build and verify / 构建验收

Build the local tarball from the Fundlix checkout. A successful local build is not proof of registry publication.
从 Fundlix 源码目录构建本地验收包。本地验收通过不代表已发布到 npm。

```sh
npm ci --ignore-scripts
node packages/cli/check.mjs
```

The check prints a temporary directory. Open it to inspect the tarball, installed
versions in `install.json`, and the exact report cited in
`openspec/changes/cli/evidence.md`. Installation uses npm. The sample needs
no key, model, database or remote data. Run these commands in that directory.

检查脚本会打印临时目录。进入该目录后可查看安装版本、候选包和证据记录。
安装需要访问 npm，示例使用合成数据，无需密钥或数据库。

```sh
export PATH="$PWD/node_modules/.bin:$PATH"
fundlix doctor
fundlix demo
fundlix data > sample.json
id=$(node -p 'require("./sample.json").runId')
fundlix read "$id"
fundlix export "$id" nav 1 1 > nav.json
fundlix-eval evaluate cases.json nav.json nav-scores
agent-engineering-suite evidence lint --change cli --stage apply
```

`data [FILE]` selects an observation from local Fundlix Data input. Omit FILE
for the synthetic example. `read` and `export` use observation IDs relative to
the current directory. Export takes a case ID, case version and rubric version.
The Eval file contains only the answer fields. Keep the Run ID and original
report alongside it. Suite checks the original smoke run's files, not the
accuracy of the answer or the later manual run.

`data [FILE]` 读取本地数据，省略文件时使用合成样例。原始记录保存在当前目录的
`runs/<id>/report.json`。导出时依次传入题号、题目版本、评分规则版本。
请另存 Run ID 和原始记录。Suite 核对脚本首次运行留下的文件，手工重跑
产生的记录另存。结构检查无法判断答案是否正确。

Use `fundlix research --help` for the existing Research CLI, including
the separate opt-in Eval batch handoff. Provider calls require explicit
authorization. 真实研究沿用已有授权和费用控制。批次交接与上述离线评分分开。
