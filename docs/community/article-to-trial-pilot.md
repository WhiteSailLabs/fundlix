# 四篇工程文章，四个可核对的问题 · Four articles, four checks

A pilot for [#739](https://github.com/hpoenixf/fundlix/issues/739), not a release requirement.
[中文试读](https://hpoenixf.com/fundlix/zh-CN/reading/#four-article-pilot) · [English reading pilot](https://hpoenixf.com/fundlix/reading/#four-article-pilot).
The link map lives in [reading-pilot.mjs](../../docs-site/reading-pilot.mjs). Treat site changes and links from article text as separate deliveries. Review hosted pages before sharing. Do not replace historical examples or version labels in the articles.

## 待审草稿，不自动发布 · Drafts, not posts

**中文**：两份年报，一份用百万美元，一份用十亿美元。报告说营收涨了 20%，怎么算？在[合成案例](https://hpoenixf.com/fundlix/zh-CN/product/#synthetic-report)里，点开两份 PDF 的 Revenue 行，把 10 亿和 12 亿放在同一单位下再做除法。再换一个问题：两份利润的会计口径不同，Fundlix 会保留「不可比」，不会硬算增长率。哪个数字、单位或链接让你卡住？请在[主仓反馈](https://github.com/hpoenixf/fundlix/issues)，不要贴个人持仓、账户或密钥。

**English**: Can you verify a 20% revenue increase without trusting an AI answer? The two [synthetic filings](https://hpoenixf.com/fundlix/product/#synthetic-report) use different units. Open the Revenue row in each PDF: USD 1,000 million becomes USD 1.2 billion. Compare like with like before dividing. When two profit figures use incompatible accounting bases, the example withholds the growth rate. If a step is unclear, [point to the row or link](https://github.com/hpoenixf/fundlix/issues); please do not share private holdings or credentials.

**渠道边界**：仓库讨论区或项目站点只分享可重复的操作；第三方社区先检查其主题与自荐规则，不默认转发，也不自动联系读者。这里没有变更 Release 通知。

## 双周摘要样稿 · Fortnightly check

Use two consecutive 14-day windows with the same UTC boundaries. Capture public repository counts at **all three** boundaries. Use the existing observation process in [#427](https://github.com/hpoenixf/fundlix/issues/427) for independent verification. Do not recruit, infer identities or add tracking. Pre-launch context only: the public GitHub repository API showed **58 stars and 11 forks** on 2026-12-22 at about 06:06 UTC, while the previous site was still live. **This is not T0.** Record T0 only after all four articles and their matching hosted trial links work in both languages; take the next snapshots at T0 + 14 and T0 + 28 days. The windows have not started, and missing observations are not zeroes.

| Metric | Window A [start, midpoint) | Window B [midpoint, end) | Source / interpretation |
|---|---|---|---|
| Stars / forks at boundary, net change | Not measured | Not measured | [Public repository](https://api.github.com/repos/hpoenixf/fundlix); compare count snapshots, not current stargazers backfilled into the past. |
| Views / unique visitors from GitHub Traffic | Unavailable here | Unavailable here | Only authorized, aggregate records; capture at the boundary before the retained window moves. |
| Site visits / outbound repository clicks | Not measured | Not measured | Only existing, consented aggregate counters. Not GitHub stars and not a linked-user funnel. |
| Independent readers who found the source, attempts, first blockage | Not measured | Not measured | Use #427; report the denominator, any hints, and missing results. Exclude maintainers, test runs and bots. |
| Changes to distribution | Not recorded | Not recorded | Note releases, a linked article, events or downtime; don't attribute a star change to this pilot. |

**Decision example / 判断办法**: Continue a link if independent readers can find the source without help. Adjust the first unclear step when readers reach it but cannot reproduce the result; record which step and how many got stuck. If comparable windows or independent observations are missing, keep the result unknown rather than expanding on star totals. Retire a broken or misleading link; do not remove the underlying historical article. No target here gates a release.
