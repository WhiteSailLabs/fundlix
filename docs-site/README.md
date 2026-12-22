# Fundlix product site

This directory owns the bilingual product introduction, trial and operator paths. Technical learning and implementation articles stay on the separate engineering site; the Reading page only curates links and short original summaries.

- English: production path /fundlix/
- 简体中文: production path /fundlix/zh-CN/
- Both languages: home, product, trial, Data, Eval, Suite, roadmap and selected reading.
- Data: /fundlix/data/ and /fundlix/zh-CN/data/. Pin the public Data and Eval commands to versions verified in clean registry installations. The home and product pages link all four projects under #ecosystem.
- Eval: /fundlix/eval/ and /fundlix/zh-CN/eval/. Suite: /fundlix/suite/ and /fundlix/zh-CN/suite/, with a developer entry under product/#developer-suite.

## Edit, check and preview

    node docs-site/build.mjs
    node docs-site/check.mjs
    python3 -m http.server 8080 --bind 127.0.0.1 --directory docs-site/public

Open http://127.0.0.1:8080/. The pages use relative links that also work below the production mount. The automated check verifies the nested path and all exact generated outputs. No new package is needed.

To preview the production mount locally, run these commands from the repository root instead:

    node docs-site/build.mjs
    preview_dir="$(mktemp -d)"
    mkdir "$preview_dir/fundlix"
    cp -R docs-site/public/. "$preview_dir/fundlix/"
    python3 -m http.server 8080 --bind 127.0.0.1 --directory "$preview_dir"

If the quick-preview server is running, stop it first to free port 8080. Open
http://127.0.0.1:8080/fundlix/ and http://127.0.0.1:8080/fundlix/zh-CN/. From the
English home page, switch to 简体中文, then open the product tab and confirm it
stays under /fundlix/zh-CN/. Stop the server with Ctrl+C when done; the temporary
directory can then be removed. Canonical URLs and the sitemap still identify the
production site. This recipe serves a local copy only; it does not publish anything.

Change localized copy in content.mjs, interactive sections in showcase.mjs and shared layout/SEO in build.mjs, regenerate the public HTML and sitemap, then submit both sources and the outputs in the same pull request. Keep the roadmap and pilot claims distinct from release-backed product functionality. Link to the repository's current Node.js requirements rather than maintaining a second copy. Existing home section anchors remain stable.

## Publishing contract

Fundlix owns the source. The existing canonical host checks out a reviewed Fundlix commit and verifies the explicit public file allowlist and SHA-256 values before copying to /fundlix/. The authoring files never ship in the public directory. Do not publish a competing site or change DNS to ship docs. Product docs publication does not deploy the application.

The public file list in check.mjs includes local-address.js, the small copy helper loaded only on Try. If scripts or clipboard access are unavailable, readers can still copy the read-only address. Never link to or probe a visitor’s loopback address. Keep both languages in the host allowlist and verify them on the canonical domain after deployment. Update the host pin only after the Fundlix source is reviewed and merged. The Suite demo runs locally from the published package.

### Reproduce the report on the product page

The CSI 300 fund quotation is a dated public disclosure, separate from the offline Orion example. The latter starts with repository-owned synthetic PDFs: FY2024 Revenue is in millions of USD; FY2025 is in billions. No model conversation or live market data is represented. To reproduce the displayed calculation, start with a supported Node version and installed locked dependencies. Specify a new output directory outside the tracked files, then run from the repository root:

```sh
node scripts/financial-report-demo.mjs "$NEW_DEMO_DIR"
node --import ./scripts/financial-report-offline-guard.mjs src/financial-report-cli.mjs verify --bundle "$NEW_DEMO_DIR/report"
node docs-site/report-example.mjs "$NEW_DEMO_DIR/report" | diff - docs-site/report-example.json
```

The generator emits only the selected comparison, its operands, PDF source references and digests. Do not publish whole workspaces or raw logs. The comparison trace is a calculation record, not a recorded stream of model events.

The generated bilingual `/fundlix/llms.txt` is a Markdown-formatted plain-text directory for people and agents. It shares its page routes, examples and reading links with the HTML site. Keep both localized `overview.txt` files. After the normal host pin/allowlist update, verify that the public response is `text/plain` and contains the Fundlix heading, both language sections and their canonical links (not an HTML error page). Run `node docs-site/check-published-index.mjs` from the deployed revision to check the exact decoded UTF-8 text, media type and HTTP status. This is an optional read-only post-deploy check, not a release gate. The directory alone does not demonstrate search indexing or AI citations.

## Interactive sections

Both languages use native controls, inline SVG and the existing docs.css file. No third-party scripts, browser API keys or new public assets are needed.

- Open the product and developer menus. Check keyboard navigation and Escape. At 390px use the Menu control to reach all eight pages.
- Switch the home chart between return and drawdown. Both paths finish at +20%. At the four checkpoints the largest declines are 10% and 20%. Open the data link to see the synthetic inputs.
- Switch among the four scenarios and follow each link. The paused saving comparison reuses the CLI result in retirement.mjs. The chart and scenario previews illustrate examples. The Product page links to the recorded report walkthrough.
- On Data, check the full catalog and the no-key, credentials and local filters (8, 3, 4 and 1 rows). Availability follows the [1.3.0 source guide](https://github.com/hpoenixf/fundlix-data/blob/v1.3.0/PROVIDERS.md).
- Eval separates the [30-case study](https://github.com/hpoenixf/fundlix-eval/tree/v0.5.0/pilot/results) from the [2.0 casebook](https://github.com/hpoenixf/fundlix-eval/blob/v0.5.0/docs/roadmap-2.0.md). Keep the study denominator and missing answers visible.
- Suite shows nine skills and four local record checks before setup. Verify that the release example stays labeled as fictional.

The mascot and logo under public/assets are exact byte copies of the approved files from docs/assets/brand. Match the approved files after brand changes, and update the host's pinned asset hashes deliberately. Open Graph uses the existing 1254×1254 mascot PNG. Search metadata and sitemap point to hpoenixf.com; any robots.txt belongs at the host root, not in this mount.

The two home pages link to localized `overview.txt` files generated from the same public copy. They are useful for readers and tools that cannot render HTML. The HTML pages remain canonical; the text files are not a separate indexing program. Delivery must retain a `text/plain` response on the canonical host.

Layout references: [Actual Budget](https://actualbudget.org/) separates product explanation, a trial and manual setup. [OpenBB](https://docs.openbb.co/) routes readers by what they want to do. The site uses these ideas without copying their content, visual assets or feature claims.

### Browser trial examples

The original five questions and the savings pause example link from both homepages to the localized Try page. The benchmark and holdings overlap examples reuse the public synthetic ETF fixtures reproducing +8% versus +3% and 80% overlap with the compare CLI. The three-year drawdown exercise uses explicitly invented checkpoint values, not licensed historical prices or an actual backtest. The same synthetic holdings show why a fictional Nasdaq-100 fund and global equity fund can overlap without claiming any real constituents. The retirement example compares ages 60 and 62 using the existing offline calculator and fixed pension assumptions; the half-year income gap is a hypothetical cash buffer check, not an insurance recommendation. In More examples, the dated fee snapshot points to page 3 of the issuer's product summary on the Shanghai Stock Exchange (510300). It does not equate the two operating fees with all costs. No browser submissions, credentials or live model calls are involved in any of these examples.

### Advanced example: IVV disclosure

The bilingual home and Try pages start with familiar fund questions. The fee entry points to the dated CSI 300 fund disclosure. On Try, the advanced reference at the end keeps the older IVV anchors and both root READMEs still link to one frozen SEC excerpt. Source and excerpt metadata live in ivv-disclosure.mjs; this was transcribed from the linked public filing. The excerpt SHA-256 covers only the normalized English lines, not the SEC HTML. It is independent of the CLI's default synthetic 7 bp demo and does not claim a live Agent result.

For an offline comparison, follow [Compare with the Try page / 与官网费用合计核对](../examples/sec-ivv-evidence/README.md#inspect-the-selected-filing-optional). The check reads the local example’s receipt and compares the dated total with this checkout. Compare only `siteExcerptSha256` with the digest in the public source details.

    node --test docs-site/ivv-disclosure.test.mjs
    node docs-site/build.mjs
    node docs-site/check.mjs

For manual checking at the production mount, open both localized Try pages on narrow and wide screens. Tab to the fee link, press Enter, and confirm the highlighted row says Total Annual Fund Operating Expenses, not Management Fee. Reload that URL and confirm the same row. Open the SEC link to check the disclosure date and both lines. When a real first-use study is run, use five new visitors and note how many independently locate the amount, date and evidence within 30 seconds. Do not count this as passed until observed.

For the reader prompt, bilingual reproduction steps and a blank offline observation sheet, see [First visit / 首次试用](../docs/verification/first-visit.md). Keep browser regression results separate from reader observations.

## Optional page analytics

The public analytics.js module mirrors the reader's site-analytics.mjs at
1831a7da4be2231bbebcdc14696a42341f92006a with a static page bootstrap.
Keep the consent key and expiry aligned across hpoenixf.com. The production
HTTPS site loads GA4 only with consent. Declining keeps all content available.
The footer privacy control reopens the choice. Test changes with
`node --test docs-site/analytics.test.mjs`. Leave automatic history, outbound,
form and search tracking disabled. Page views do not establish installations.

## Optional browser measurement (candidate, not production)

For a scoped desktop-Chrome rendering check, run `python3 docs-site/viewport-evidence.py ./viewport-evidence` from the repository root with a local Chrome/Chromium and matching ChromeDriver on PATH (optional `CHROME_BIN` and `CHROMEDRIVER` overrides). The local script installs nothing. Provide a font that covers Chinese, e.g. Noto Sans CJK SC. The optional **product-site viewport evidence** Action uses the browser preinstalled on a public Ubuntu runner and installs Ubuntu’s `fonts-noto-cjk` only if no Chinese font is present; manually choose the reviewed ref to repeat it. It does not run on release, publish or deploy events. Do not commit the output folder.

The only content this check serves is `docs-site/public/`. It captures both languages of Product, Suite and Try at 360, 390 and 1280 CSS pixels, follows the free example and language selector with the keyboard, and never opens the visitor’s local workspace link. The artifact contains PNGs and a JSON receipt with the commit, file digests, browser versions, geometry, distinct/nonblank glyph-rendering results for four Chinese characters, and possible repeated headings or links for review. These are candidate screenshots with desktop Chrome at emulated sizes, not first-time reader feedback, physical Android/iOS tests or a live deployment receipt.
