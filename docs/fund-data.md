# Fundlix Data · 自选数据源 / Choose a data source

`npm ci` 会自动安装固定版本的 [@fundlix/data 1.3.0](https://www.npmjs.com/package/@fundlix/data)。不用克隆第二个仓库，不用注册服务商。安装完成后，默认示例只读本机的合成材料。

The standard install includes @fundlix/data 1.3.0 with zero additional transitive dependencies. After installation the default example reads only local, synthetic observations.

[不安装官方 SDK，直接使用自有数据研究和生成图表](data-research.zh-CN.md)

## 从空目录试用 / Try the standalone package

在空目录安装[正式版](https://github.com/hpoenixf/fundlix-data/releases/tag/v1.3.0)。前两步需要 npm，安装包需要联网。最后一步直接运行本地程序，缺包时不会临时下载。

Start in an empty directory. Installation downloads the exact release. The last command runs the installed CLI offline without credentials or a database.

```sh
npm init -y
npm install --save-exact @fundlix/data@1.3.0 --ignore-scripts --no-audit --no-fund
node node_modules/.bin/fundlix-data
```

在输出中核对 `observation`。合成样例 2028-02-29 的单位净值为每份 1.2345 元，披露日在次日。相同代码、相同日期的未复权收盘价为 1.3200 元。按净值查询时，不能用收盘价填补缺失。用 `knownBy` 限定到 2 月 29 日时，次日才披露的数值不可用。

Check the synthetic NAV of 1.2345 CNY per share on 2028-02-29. Its disclosure date is 2028-03-01. A same-day unadjusted close of 1.3200 belongs to a different metric. The earlier cutoff withholds the NAV. For a real disclosure, the [manager example](https://github.com/hpoenixf/fundlix-data/blob/v1.3.0/RELEASE.md#manager-disclosure-check-on-2026-12-19) identifies the share class, date and page. Both documents come from one manager. Independent vendor agreement remains open.

## 在 Fundlix 里复核 / Verify the installed host

回到 Fundlix 根目录，用完整安装运行。最后一条命令从公共 npm 下载锁定的包，先核对 SHA-512，再断网安装到临时目录中，验证 TypeScript 导入、异常返回、宿主文件和示例输出。加上可信的 Data Git 仓库路径可从标签独立重建，需另下载编译依赖。

From the host root, run the standard installation. The final check fetches the public tarball, verifies lockfile integrity, installs offline in a disposable project and compares its files and CLI result with this host. To compare the rebuilt archive too, pass a trusted Data repository path as the sole argument. That step downloads build dependencies and uses the tag without changing either checkout.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run data
npm run data -- --input fixtures/fund-observations.v1.json
npm run data -- --input fixtures/fund-observations.v1.json --from 2028-02-28
node scripts/acceptance/data-package.mjs
```

[Data v1.3.0 source](https://github.com/hpoenixf/fundlix-data/commit/6a5d6b58450f7540b60dd603d7c9bfbf46227049) · [Host integrity](../package-lock.json). A null `sourceCommit` means the rebuild was skipped. No provider request is part of this check.

## 不安装可选 SDK / Without the optional SDK

按需另开一个干净目录，用下列命令验证离线 Agent 和独立 Data Bridge。省略可选包后，宿主的 Data 和 SEC 命令不可用。重新完整安装可恢复。

The standard `npm ci` includes the optional Data SDK. The legacy `npm run data` command and SEC reader use that SDK. Install without optional packages when you want the rest of the application without the SDK, then start the Agent CLI directly.

The Data Bridge is also a standalone SDK-free package. It can be packed and installed into an empty ESM project without installing any dependencies. Run this from the repository to verify that path.

```sh
npm ci --omit=optional
node src/agent/cli.mjs --list
npm pack ./packages/data-bridge
```

In a scratch project, install the resulting tarball and import `createBridge` and `localProvider` from `@fundlix/data-bridge`. The bridge accepts local fixture data with no network or SDK. The optional adapter at `src/data/official.mjs` dynamically imports `@fundlix/data` only when `officialProvider` is called. It accepts an explicit local SDK fixture and returns the provider interface expected by the bridge. The host must keep that adapter disabled unless it intentionally enables the SDK.

The standard installation preserves the SEC CLI and the `npm run data` behavior. Under `--omit=optional`, those SDK-backed entry points are unavailable, while `node src/agent/cli.mjs --list` and local Data Bridge startup continue to work.

## 换成本地数据 / Bring your own file

复制[样例](../fixtures/fund-observations.v1.json)，修改 query 中的市场、代码、份额、指标和日期。将 observations 换成自己的记录，或另存为独立的 JSON 数组并指定 `--source`。下例保留同一查询，只换数据。去掉该参数即可恢复文件中的原始来源。

Copy the fixture, set the exact query and supply your own observations. A separate array replaces all rows for one invocation. This example writes a new local file with one synthetic observation.

```sh
node --input-type=module -e "import fs from 'node:fs'; const [row] = JSON.parse(fs.readFileSync('fixtures/fund-observations.v1.json')).observations; row.source.provider='local'; row.value='1.25'; fs.writeFileSync('my-rows.json',JSON.stringify([row]),{flag:'wx',mode:0o600})"
npm run data -- --input fixtures/fund-observations.v1.json --source my-rows.json
```

每份文件限 128 KiB，最多 256 条记录。数值用十进制字符串。来源标明 provider、可公开的 reference 和身份核验方式。缺失返回 missing，同日重复匹配会报错。knownBy 指定历史截止日，披露未知或过晚时不返回数值。不得把密钥、持仓或带凭证的链接放进来源字段。个人文件请放在仓库外。

Each file is limited to 128 KiB and the row limit is 256. Use decimal strings and public source references. A missing date stays missing. Duplicates fail. Set knownBy to exclude later or undated disclosures. Keep private files outside Git and credentials out of the rows.

若收到 `FUND_DATA_INVALID_CONTRACT`，请检查字段、日期、单位和份额。若收到 `FUND_DATA_AMBIGUOUS_OBSERVATION`，请先消除同一日期的重复记录。删除 `--source` 即可恢复样例。需要禁用自有服务时停止传入回调，并在服务商处撤销相应凭据。

For a contract error, check the [package schema](https://github.com/hpoenixf/fundlix-data/blob/v1.3.0/API.md). For an ambiguous observation, remove duplicates for that identity and date. Omit `--source` to use the file's original rows. To disable an external source, stop passing its callback and revoke the credential with the provider.

## 接入自己的服务 / Use a callback

在自己的可信代码里把数据转换成同样的记录。回调只收到校验后的只读查询。调用方负责授权、超时和密钥管理。失败不会自动调用另一个服务商。CLI 不加载第三方脚本。

A trusted application can adapt its data with a function. The callback receives only a validated, frozen query. It owns authorization and timeouts. There is no automatic fallback or dynamic plugin loading. Run from the Fundlix checkout.

```js
import { readFileSync } from 'node:fs';
import { readFund } from '@fundlix/data';

const { query } = JSON.parse(readFileSync('fixtures/fund-observations.v1.json'));
const lookup = async ({ fund }) =>
  JSON.parse(readFileSync('my-rows.json')).filter(row => row.fund.code === fund.code);
console.log(await readFund(query, lookup));
```

[数据契约与供应商 / Contracts and providers](https://github.com/hpoenixf/fundlix-data/issues) · [产品接入 / Product integration](https://github.com/hpoenixf/fundlix/issues/481)
