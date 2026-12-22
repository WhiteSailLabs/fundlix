# Who acts next? / 这一步轮到谁？

Start in the [live contribution views](../../CONTRIBUTING.md#first-contribution--第一次贡献). These examples are for reading the queue. They do not post comments, claim an issue, request reviews, or merge. / 先看[实时入口](../../CONTRIBUTING.md#first-contribution--第一次贡献)。下面只读状态，不改变任务归属，也不触发评审或合并。

## Can I pick this issue? / 这张题能接吗？

No assignee is not proof of availability. Open the issue. Check the latest claim or hand-back **and** linked open PRs. If they disagree, wait for a maintainer. / 不要只看有没有负责人。原 Issue 下的认领或交回留言、当前指派和关联 PR，三者要一起看。

The [pinned Suite walkthrough](https://github.com/hpoenixf/agent-engineering-suite/tree/5064c4269dcc72fd8a6c37285a6fbdef8fc20ebd/examples/contribution-availability) includes four **fictional** records. Their labels are not live GitHub counts. In a checkout of that revision, run:

```sh
node examples/contribution-availability/report.mjs examples/contribution-availability/sample.json
node --test examples/contribution-availability/availability.test.mjs
```

| Sample / 合成记录 | How to read it / 判断 |
| --- | --- |
| 101 → available | No conflicting claim or PR in the checked snapshot. Refresh before starting. / 所核范围无人接，动手前再刷新。 |
| 102 → active | No assignee, but the claim and linked PR match. / 没有指派，但已有同一人认领并提交 PR。 |
| 103 → confirm | Claimant and assignee differ. Do not start the same patch. / 认领者与负责人不同，先确认。 |
| 104 → handed-back | An explicit return with no conflicting active work. Read the handoff. / 已明确交回且无其他在做事项，先读交接。 |

## I opened a PR. What now? / PR 提了，下一步呢？

Open the PR's **Conversation** and **Reviewers** panels. Drafts remain visible; the author marks them ready. A change request usually needs an author update. If both a change request and a pending reviewer appear, check *which reviewer* was asked again; the author and reviewer may each have work left.

用 GitHub 网页就能查：草稿由作者转为待审；有人要求修改时，先看作者是否已改、改后又请了谁复审。旧修改请求和新评审请求可能来自不同的人，不要只看最后一条留言。

For a repeatable check, use an already signed-in [GitHub CLI](https://cli.github.com/manual/gh_pr_view) in your Fundlix checkout. Replace 123 with a real PR number. Repeat the **same read** after a review update; old snapshots never refresh themselves.

```sh
gh pr view 123 --repo hpoenixf/fundlix --json state,isDraft,reviewDecision,reviewRequests,latestReviews |
  node examples/contribution-inbox/review.mjs
```

| Result / 输出 | Next step / 下一步 |
| --- | --- |
| AUTHOR_MARK_READY | Author: finish the draft and mark it ready. / 作者完善草稿后转为待审。 |
| FIRST_REVIEW_NOT_RECORDED / REVIEWER_NEEDED | No review recorded in this snapshot, or GitHub requires review. / 尚无评审记录，或仓库要求评审。 |
| AUTHOR_ADDRESS_CHANGES | Author: respond to the requested changes. / 作者回应修改意见。 |
| REQUESTED_REVIEWER | A reviewer is requested. See the PR for their name. / 已请求评审，回原 PR 看具体人。 |
| AUTHOR_AND_REVIEWER_CHECK_TIMELINE | Changes and a review request coexist. Check the review timeline. / 有修改要求也有人待评，双方核对时间线。 |
| CHECK_REMAINING_REQUIREMENTS | Review approved; still inspect CI, threads and applicable permissions. / 评审已过，不等于可以合并。 |
| CHECK_TIMELINE / NOT_OPEN | Insufficient or ambiguous data, or PR already closed/merged. / 信息不足或状态不确定，回原 PR；已关闭或合入则不在队列。 |

No GitHub account is needed for the **offline synthetic replay** below. It covers the same PR changing from draft to ready, receiving a change request and returning for review, plus missing data. It is a maintainer test, **not** evidence of outside adoption. / 本地合成回放无需账号，不代表有真实外部贡献者参与。

```sh
node --test test/contribution-inbox.test.mjs
```
