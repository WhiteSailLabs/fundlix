# 首次试用记录 / First visit

## 给读者 / For the reader

只发对应语言的问题和入口。请先自己操作，遇到卡点就停下来。无需登录、上传材料或告诉别人你的持仓。

Share just the question and one link. Work independently until you get stuck. No login, portfolio or upload is needed.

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

From a Fundlix checkout, use a new private directory for each exhibit and version. 每个样例、版本单独建档。第一条命令只生成空表，编辑后再运行最后一条。

```sh
study="$(mktemp -d)"
node scripts/acceptance/first-visit.mjs --blank > "$study/visits.json"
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

停存一年样例待 [#504](https://github.com/hpoenixf/fundlix/issues/504) 正式提供入口后再试。另建 `savings` 表，填该版本公开的输入摘要，询问“养老缺口为什么变化？请指出受影响的月份并复算”。不要在问题中给出结果。若无公开版本或摘要，保留待验。

Wait for a published savings exhibit with a verifiable input digest. Ask which months explain the change in the retirement gap and have the reader recompute it. Use a separate `savings` file. Its results never count toward the IVV threshold.
