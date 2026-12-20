# Read one IVV prospectus disclosure with local MCP

This opt-in command uses the existing trusted MCP reader in a local process. It does not enable a tool in normal Fundlix sessions, call a model, use a key, or fetch any website.

## Try it from the repository root

Use the Node version and locked dependencies documented by Fundlix.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node examples/sec-ivv-evidence/example.mjs
node --test examples/sec-ivv-evidence/example.test.mjs
```

With no arguments, **7 bp is made-up fixture data**. The result includes the MCP protocol receipt, an excerpt digest and an input digest.

## Inspect the selected filing (optional)

Check the [SEC filing index](https://www.sec.gov/Archives/edgar/data/1100663/000119312526327930/0001193125-26-327930-index.htm) for IVV, 497K and the July 31, 2026 filing date. Open its [primary HTML](https://www.sec.gov/Archives/edgar/data/1100663/000119312526327930/d113852d497k.htm), save that HTML locally (page source or HTML only, not PDF), and explicitly select the saved file:

```sh
node examples/sec-ivv-evidence/example.mjs --filing /path/to/d113852d497k.htm
```

The disclosed **total annual fund operating expenses** in this particular filing are **0.03% (3 bp)**. This is a percentage of the value of an investment, not a currency amount, trading cost, quote, NAV, or statement of today's fee. The reader requires the dated IVV heading and one clearly labeled total. It reports the rate in your file. The optional check below flags a different rate. Check the linked source yourself. A local file's hash binds what was read; it does not authenticate the file as SEC-served bytes. Inspect time and filing date are different.

<details>
<summary>Compare with the Try page / 与官网费用合计核对</summary>

From the repository root, replace the path with your saved HTML. 在仓库根目录运行，路径换成上面保存的原始 HTML。

```sh
node examples/sec-ivv-evidence/example.mjs --filing "/path/to/d113852d497k.htm" | node scripts/acceptance/check-ivv.mjs
```

A `row-match` checks the dated total against the site source in this checkout. The file origin stays `unverified`. Only `siteExcerptSha256` corresponds to the digest on the [Try page](https://hpoenixf.com/fundlix/try/#ivv-disclosure). See the [three digest definitions](../../docs/verification/first-visit.md#ivv-local-check).

`row-match` 只表示与当前检出版本中的费用合计行相符，文件来源仍需自行核实。请用 `siteExcerptSha256` 与[试用页](https://hpoenixf.com/fundlix/zh-CN/try/#ivv-disclosure)的摘录摘要比对。[三种摘要的含义](../../docs/verification/first-visit.md#ivv-local-check)各不相同。

</details>

[SEC reuse guidance](https://www.sec.gov/about/webmaster-frequently-asked-questions) permits reuse of public EDGAR filings. This example deliberately does not scrape or automate downloads. [SEC Fair Access](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data) applies to any future programmatic acquisition. Only one fixed filing is in scope; never point the example at private holdings or other sensitive data.
