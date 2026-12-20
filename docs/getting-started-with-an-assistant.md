# Start Fundlix with Codex or Claude Code

[Browse the product guide](https://hpoenixf.com/fundlix/) or try the [v1.7.0 source release](https://github.com/hpoenixf/fundlix/releases/tag/v1.7.0) in a new directory. Check `node --version` against `>=22.23.2 <23 || >=24.12.0 <25 || >=26.15.1 <27`. Use Node 26.15.1 for the full walkthrough. Node 22 and 24 cover only the offline CLI.

## Save and reopen a report

```sh
git clone https://github.com/hpoenixf/fundlix.git
cd fundlix
git checkout --detach v1.7.0
git rev-parse HEAD
```

Check that the commit is `343e9fd51343e1dbc8b871d9a3d455186145cd06` before installing. Stop if it differs.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run agent -- --case document-compare
```

Cloning and installation need network access. The demo then uses bundled synthetic documents offline, with no key or model request. If installation fails, check the Node version and retry the locked install in the checkout.

Look for four completed cases in the terminal. Open `report.md` in the `directory` printed for T1. In “Acquired sources”, match the first ResultRef to a `resultRef` in `content-index.json`. Follow its `recordPath` from the same directory and compare `value.text`, `value.page` and `value.sha256` with the citation. You can reopen these files after the process exits.

## Optional public lookup

With your permission the [SEC EDGAR CLI](sec-edgar-quickstart.md) sends your name or organization and reachable email to the SEC in the User-Agent header. Set `FUNDLIX_SEC_USER_AGENT` privately on your machine first. This step uses the network, without a data key or model call.

```sh
node src/sec-edgar-cli.mjs --issuer AAPL --period-end 2025-09-27
```

In the terminal JSON, compare `metric.value` in whole USD for the year ended 2025-09-27 with total net sales in the [original 10-K](https://www.sec.gov/Archives/edgar/data/320193/000032019325000079/aapl-20250927.htm) at `filing.url` (millions of USD). Check `evidence.companyfacts.retrievedAt` for the lookup time. On `SEC_USER_AGENT_REQUIRED`, stop and set the contact locally. If access is denied or limited, report the error and leave the number unverified.

To inspect one ETF disclosure, use the separate [local IVV MCP example](../examples/sec-ivv-evidence/README.md). Its default 7 bp is synthetic. Select the July 31, 2026 prospectus HTML yourself to inspect the actual row. The AAPL command does not enable MCP.

## Copy into Codex or Claude Code

> In a fresh folder, follow this guide at v1.7.0. Check Node, show the commit, run document-compare offline and show me the saved report and the original T1 passage. Preserve existing edits. Do not use private files, deploy or start a public service.
>
> Only if I choose the AAPL lookup, explain what goes to the SEC and wait for my approval. Reuse the local configuration without reading or printing its value. For a separate model trial, follow the [versioned configuration guide](https://github.com/hpoenixf/fundlix/blob/v1.7.0/docs/local-gui-live.md). Check the provider, endpoint, model, permissions and cost with me first. Keep data and model credentials separate. I will authorize on the official site or enter secrets locally. Never put them in chat, logs, scripts or Git. Do not subscribe, spend, switch providers or use Yahoo. Stop on missing prerequisites and report data and model results separately.
