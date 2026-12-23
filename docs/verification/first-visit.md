# 首次试用记录 / First visit

## 给读者 / For the reader

只发对应语言的问题和入口。请先自己操作，遇到卡点就停下来。无需登录、上传材料或告诉别人你的持仓。

Share just the question and one link. Work independently until you get stuck. No login, portfolio or upload is needed.

- [中文：如果第一年不存养老钱](https://hpoenixf.com/fundlix/zh-CN/try/#retirement)　两种方案为什么不同？请找出受影响的月份，自己算一次，并说明生活费是否算在差额里。
- [English: a year without saving](https://hpoenixf.com/fundlix/try/#retirement) · Why do the plans differ? Find the affected months and work out the difference. Does it include living costs?

历史费用样例 / Original fee exercise:

- [中文试用](https://hpoenixf.com/fundlix/zh-CN/try/#ivv-disclosure)　IVV 这笔费用在原表哪一行？请指出金额或费率、文件日期和依据，用自己的话解释。关掉页面，再从入口找一次。
- [English trial](https://hpoenixf.com/fundlix/try/#ivv-disclosure) · Which line supports the IVV fee? Show the amount or rate, document date and evidence. Explain the fee in your own words. Close the page and find the evidence again.

### 可选的独立安装 / Optional standalone check

在新空目录使用 Node 26.15.1。安装需要网络。最后一步只读合成样例，不传真实资料。请找出单位净值、观察日、披露日和来源，说明收盘价能否替代净值。退出后再跑最后一步，比较结果。遇到失败就记录第一条没跑通的命令，不粘贴原始日志。

Use Node 26.15.1 in an empty directory. Installation downloads the [published Data package](https://github.com/hpoenixf/fundlix-data/releases/tag/v1.3.0). The last step runs offline. Find the synthetic NAV, observation date, disclosure date and source. Can a market close fill a missing NAV? Repeat the last command in a new process. Record which step failed without sharing logs.

```sh
npm init -y
npm install --save-exact @fundlix/data@1.3.0 --ignore-scripts --no-audit --no-fund
node node_modules/.bin/fundlix-data
```

## 观察者使用 / For the observer

征得同意后，每位首次试用且未参与开发的读者只占一个编号。按事先确定的顺序观察五位，保留失败和中断，不挑选成功记录。不要保存姓名、联系方式、原话、密钥、录屏或个人财务数据。只在本机保存记录，勿提交入库。自动化检查不计入人数。

With consent, use one slot per first-time reader who did not develop the product. Choose five before observing. Keep failures and interruptions in the cohort. Keep the file private and outside Git. Collect no names, contact details, quotes, keys, recordings or financial data. Browser tests and developer runs cannot fill a slot.

From a Fundlix checkout, use a new private directory for each exhibit and version. 每个样例、版本单独建档。下面以养老样例为例：第一条 `node` 命令只生成空表，编辑后再汇总。原费用样例仍用 `--blank ivv`（或只写 `--blank`）。

```sh
study="$(mktemp -d)"
node scripts/acceptance/first-visit.mjs --blank savings > "$study/visits.json"
node scripts/acceptance/first-visit.mjs < "$study/visits.json"
```

| Field | 填写规则 / How to record |
| --- | --- |
| exhibit, version | `ivv` 填页面来源说明中 64 位小写摘录摘要。For IVV copy the normalized excerpt SHA-256 displayed on the page. Record a new cohort if the digest changes. |
| slot, eligible | 编号 1 到 5，不与身份信息关联。Use `true` only after verifying eligibility. Duplicate slots are rejected. The tool cannot establish eligibility or recognize a repeat visitor. |
| language, device | `en` or `zh-CN`, and `desktop`, `mobile` or `tablet`. |
| opened, evidence | 打开入口和找到正确行、费率、日期分开填。Record opening separately from locating the exact row, rate and date. |
| seconds | 从打开入口到首次指出完整依据的秒数。Time to the complete finding. Leave unknown times null. |
| explained, repeated | 独立解释含义、关闭后无提示重找分别记录。Record an explanation in the reader’s own words and a fresh unaided repeat separately. |
| blocker, help | 首个卡点和首次解释完成前所需提示分别记为 `entry`, `language`, `location`, `interpretation`, `replay` or `other`. Use `none` for help only when no prompt was needed. Leave unobserved fields null. |

### 核对答案与结果 / Review after the attempt

IVV 应定位 2026-07-31 文件的 **Total Annual Fund Operating Expenses**，年费率 0.03%（3 个基点）。管理费数字相同，行名不符仍未找到依据。[原始披露](https://www.sec.gov/Archives/edgar/data/1100663/000119312526327930/d113852d497k.htm)。观察五人中至少四人独立找到并解释，另看 30 秒内定位的人数。没有观察时结果为 `unobserved`，有未判定者为 `incomplete`。

For the IVV cohort, `met` requires four of five eligible readers to find and explain the total annual operating expenses without help. Management Fee has the same number and is the wrong row. The 30-second finding count and unaided repeat count are separate. Use the opening and evidence counts to locate drop-off. For the Data exercise, check `observation` against [the package contract](https://github.com/hpoenixf/fundlix-data/blob/v1.3.0/API.md) and the [dated manager disclosure](https://github.com/hpoenixf/fundlix-data/blob/v1.3.0/RELEASE.md#manager-disclosure-check-on-2026-12-19). The fixture uses 1.2345 CNY per share on 2028-02-29, disclosed 2028-03-01, with synthetic source identity. A closing price is a different metric. Keep installation notes separate from the IVV tally.

<a id="ivv-local-check"></a>

<details>
<summary>试用结束后，用本地 HTML 复核费用合计 / Recheck the total against saved HTML after the trial</summary>

先核对 [SEC 文件目录](https://www.sec.gov/Archives/edgar/data/1100663/000119312526327930/0001193125-26-327930-index.htm)中的 IVV、497K、2026-07-31 和编号 `0001193125-26-327930`。将[招募说明书](https://www.sec.gov/Archives/edgar/data/1100663/000119312526327930/d113852d497k.htm)另存为原始 HTML。按[本地示例](../../examples/sec-ivv-evidence/README.md)安装依赖后，在仓库根目录运行下列命令，把示例路径换成本机文件路径。省去 `--filing` 会得到合成的 7 个基点，复核会失败。

Check IVV, form 497K, July 31, 2026 and accession `0001193125-26-327930` in the [SEC index](https://www.sec.gov/Archives/edgar/data/1100663/000119312526327930/0001193125-26-327930-index.htm). Save the [primary filing](https://www.sec.gov/Archives/edgar/data/1100663/000119312526327930/d113852d497k.htm) as HTML only. Follow the [local example](../../examples/sec-ivv-evidence/README.md) to install dependencies. From the repository root, substitute the saved file path below. Omitting `--filing` selects the synthetic 7 bp example, which fails this check.

```sh
node examples/sec-ivv-evidence/example.mjs --filing "/path/to/d113852d497k.htm" | node scripts/acceptance/check-ivv.mjs
```

`row-match` 表示本地结果与当前检出版本的官网摘录在披露编号、日期、费用行和费率上相符。请看 `Total Annual Fund Operating Expenses` 的 0.03%（3 个基点）。即使管理费也是 0.03%，它仍是另一行。`origin` 保持 `unverified`，编号和网址由示例预设，请自行确认文件来源。出现 `IVV_RECEIPT_MISMATCH` 时先单独运行管道左侧命令，核对文件与费用行。

`row-match` means the local receipt matches the checked-out exhibit on accession, date, row and rate. Look for **Total Annual Fund Operating Expenses** at 0.03% (3 bp). A matching **Management Fee** amount does not qualify. The reader supplies a fixed accession and URL. Check the file source yourself, as the origin stays `unverified`. If you see `IVV_RECEIPT_MISMATCH`, run the left side alone and inspect the file and row.

| SHA-256 | 对应内容 / What it covers |
| --- | --- |
| `siteExcerptSha256` | 官网规范化后的三行英文，可与试用页来源说明核对。Digest of the three normalized English rows. Compare this value with the one on the Try page. |
| `originalHtmlSha256` | 本地示例读到的 HTML 字节。The reader reports the digest of the saved HTML bytes. |
| `evidenceSha256` | 含来源提示和费用合计的文字。The check hashes the extracted statement including its origin warning. |

三者分别核对，无需相等。复核结果不计入首次试用人数。Each digest covers different content. This check contributes no reader observation.

</details>

养老样例单独建 `savings` 表。观察者展开页面的「查看版本与复算命令」，把“合成家庭输入摘要（SHA-256）”原样填入 `version`，不是提交号或网页地址。若线上页还没有该摘要，留作待验，不用本地值代填。试用后再核对：差额只来自少存的 12 笔，生活费另有来源。

For the savings exercise, use a separate `savings` file. In “Source and reproduction commands”, copy the synthetic household input SHA-256 into `version`. If the live page does not show it, wait; a local digest is not a substitute. After the attempt, check whether the reader distinguished missed deposits from living costs. These observations never count toward the IVV threshold.
