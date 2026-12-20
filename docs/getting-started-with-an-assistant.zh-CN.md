# 用 Codex 或 Claude Code 上手 Fundlix

可以先看[产品指南](https://hpoenixf.com/fundlix/zh-CN/)。要在本机试用，请在新目录检出 [v1.7.0 正式版源码](https://github.com/hpoenixf/fundlix/releases/tag/v1.7.0)。运行 `node --version`，核对版本范围 `>=22.23.2 <23 || >=24.12.0 <25 || >=26.15.1 <27`。建议全程使用 Node 26.15.1。Node 22 和 24 仅适用于离线 CLI。

## 保存报告，回查原文

```sh
git clone https://github.com/hpoenixf/fundlix.git
cd fundlix
git checkout --detach v1.7.0
git rev-parse HEAD
```

核对提交号是否为 `343e9fd51343e1dbc8b871d9a3d455186145cd06`。如果不一致，请停下检查来源。确认一致后再安装。

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run agent -- --case document-compare
```

克隆和安装需要联网。安装后，示例只读随附的合成材料，离线运行，无需密钥，也不调用模型。安装失败时，先核对 Node 版本，再到仓库根目录重跑上面的安装命令。

终端应显示四项已完成的案例。打开 T1 输出的 `directory` 里的 `report.md`，在“Acquired sources”中找到第一条 ResultRef。用它匹配同目录 `content-index.json` 里的 `resultRef`，再从这个目录按 `recordPath` 打开记录。对照引文核查原文 `value.text`、页码 `value.page` 和摘要 `value.sha256`。进程退出后仍可直接打开这些文件。

## 可选的公开年报查询

经你同意，[SEC EDGAR 命令行工具](sec-edgar-quickstart.md)会通过 User-Agent 请求头，把你的姓名或机构名和有效邮箱发给 SEC。请先在本机私下设置 `FUNDLIX_SEC_USER_AGENT`。这一步需要联网，无需数据 Key，也不调用模型。

```sh
node src/sec-edgar-cli.mjs --issuer AAPL --period-end 2025-09-27
```

在终端 JSON 中查看截至 2025-09-27 财年的净销售额 `metric.value`，单位为美元。用 `filing.url` 打开[原始 10-K 年报](https://www.sec.gov/Archives/edgar/data/320193/000032019325000079/aapl-20250927.htm)，核对以百万美元列示的 Total net sales。查取时间见 `evidence.companyfacts.retrievedAt`。遇到 `SEC_USER_AGENT_REQUIRED` 就停下，在本机配置联系方式。若被拒绝或限流，说明错误，保留数值未核实的状态。

要查 ETF 披露，请另看[本地 IVV MCP 示例](../examples/sec-ivv-evidence/README.md)。默认的 7 个基点来自合成样例。要核实实际费率，请自行选取 2026 年 7 月 31 日的招募说明书 HTML。上面的 AAPL 命令不会启用 MCP。

## 复制给 Codex 或 Claude Code

> 在新目录按本指南检出 v1.7.0。核对 Node，告诉我提交号，离线运行 document-compare，展示报告路径和 T1 的原始引文。保留现有改动，不用私人文件，不部署，不开放服务。
>
> 只有我选择查询 AAPL 时才说明会向 SEC 发送哪些信息，等我同意后复用本机配置，不读取或打印配置值。若我另行要求试用真实模型，请按[对应版本的配置说明](https://github.com/hpoenixf/fundlix/blob/v1.7.0/docs/local-gui-live.md)，先跟我确认服务商、端点、模型、权限和费用。数据与模型的凭据分开，由我在官网授权或在本机安全输入。不要把密钥写进对话、日志、脚本或 Git，不订阅、不付费、不切换服务商、不用 Yahoo。条件不足就停下说明，分别报告数据查询和模型调用结果。
