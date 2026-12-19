# Fundlix CLI · 1.7.0

## Install by version / 按版本安装

Once the version is public, install it from an empty directory. The initial
install fetches public npm dependencies; the demo itself needs no model key,
server or database. Supported Node releases start at 22.23.2, 24.12.0 and
26.15.1 within those major versions.

版本正式发布后可从空目录安装。首次安装下载公开 npm 依赖；离线演示不需要
模型密钥、服务端或数据库。Node 支持 22.23.2、24.12.0、26.15.1 起的对应大版本。

```sh
npm exec --yes --package=@fundlix/cli@1.7.0 -- fundlix demo
npm install -g --ignore-scripts @fundlix/cli@1.7.0
fundlix --version
fundlix doctor
```

Pin a version to reproduce a run. To upgrade, install the next verified version
explicitly; existing saved reports do not require a new model call.
固定安装版本便于复现。升级时明确安装下一已验证版本；读回原报告不会重跑模型。

## Try a reviewed local tarball / 试用本地验收包

```sh
npm exec --yes --package=./fundlix-cli-1.7.0.tgz -- fundlix demo
npm install -g --ignore-scripts ./fundlix-cli-1.7.0.tgz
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
