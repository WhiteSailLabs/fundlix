import contextlib
import io
import unittest
from scripts.ci import owner_pr_merge as merge


class ReviewedMerge(unittest.TestCase):
    def test_scope_and_latest_owner_receipt(self):
        self.assertFalse(merge.ordinary("scripts/ci/publish-approved.mjs", "added"))
        receipt = dict(
            id=1,
            author_association="OWNER",
            user={"id": 1},
            created_at="t",
            updated_at="t",
            body="/merge-reviewed abc",
        )
        self.assertTrue(merge.comment_ready([receipt], "abc", 1))
        self.assertFalse(
            merge.comment_ready(
                [receipt, dict(receipt, id=2, body="/hold-merge abc")], "abc", 1
            )
        )

    def test_stale_ci_is_no_action_but_review_commands_remain_exact(self):
        old, head = "a" * 40, "b" * 40
        pr = dict(
            number=4, state="open", draft=False, user={"id": 1},
            base={"ref": "main", "repo": {"id": 5}},
            head={"ref": "topic", "repo": {"id": 5}, "sha": head},
        )
        for event in ("workflow_dispatch", "issue_comment", "workflow_run"):
            with self.subTest(event=event):
                self.assertTrue(merge.scope(pr, 4, head, 5, 1, event=event))
                if event != "workflow_run":
                    with self.assertRaisesRegex(ValueError, "reviewed head changed"):
                        merge.scope(pr, 4, old, 5, 1, event=event)
        with contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertFalse(merge.scope(pr, 4, old, 5, 1, event="workflow_run"))
        self.assertIn("no merge", output.getvalue())

        # A stale event cannot turn an external/fork/held PR into a green candidate.
        for changed, error in [
            ({"user": {"id": 999}}, "not internal ordinary PR"),
            ({"head": {**pr["head"], "repo": {"id": 999}}}, "not internal ordinary PR"),
            ({"labels": [{"name": "do-not-merge"}]}, "hold label"),
        ]:
            with self.subTest(changed=changed):
                with self.assertRaisesRegex(ValueError, error):
                    merge.scope({**pr, **changed}, 4, old, 5, 1, event="workflow_run")

    def test_required_pr_jobs(self):
        paths = ["docs-site/viewport-evidence.py"]
        verify = dict(on={"pull_request": {}}, jobs={"test": {}})
        viewport = dict(on={"pull_request": {"paths": paths}}, jobs={"evidence": {}})
        configs = {
            ".github/workflows/verify.yml": (1, verify),
            ".github/workflows/product-viewport-evidence.yml": (2, viewport),
        }
        runs = [
            dict(
                workflow_id=wid,
                path=path,
                id=wid,
                run_attempt=1,
                event="pull_request",
                head_sha="abc",
                head_repository={"id": 5},
                head_branch="topic",
                pull_requests=[{"number": 4}],
                status="completed",
                conclusion="success",
                jobs=[
                    dict(
                        name=next(iter(flow["jobs"])),
                        status="completed",
                        conclusion="success",
                    )
                ],
            )
            for path, (wid, flow) in configs.items()
        ]
        self.assertEqual(merge.check_ci(paths, configs, runs, 4, "abc", 5, "topic"), 2)
        for status in ["skipped", "failure"]:
            runs[-1]["jobs"][0]["conclusion"] = status
            with self.assertRaises(ValueError):
                merge.check_ci(paths, configs, runs, 4, "abc", 5, "topic")
        with self.assertRaises(ValueError):
            merge.check_ci(paths, configs, runs[:1], 4, "abc", 5, "topic")

    def test_cli_delta_requires_pr_evidence_even_when_release_only_jobs_skip(self):
        path = ".github/workflows/cli-release-delta.yml"
        flow = dict(
            on={"pull_request": {}},
            jobs={
                "evidence": {},
                "build": {"if": "github.event_name == 'workflow_run'"},
                "compare": {"needs": ["evidence", "build"]},
            },
        )
        verify = ".github/workflows/verify.yml"
        configs = {
            verify: (1, dict(on={"pull_request": {}}, jobs={"verify": {}})),
            path: (2, flow),
        }

        def job(name, conclusion):
            return dict(name=name, status="completed", conclusion=conclusion)

        run = dict(
            id=1,
            run_attempt=1,
            event="pull_request",
            head_sha="s",
            head_repository={"id": 5},
            head_branch="b",
            pull_requests=[{"number": 4}],
            status="completed",
            conclusion="success",
        )
        runs = [
            dict(run, path=verify, workflow_id=1, jobs=[job("verify", "success")]),
            dict(
                run,
                path=path,
                workflow_id=2,
                jobs=[
                    job("evidence", "success"),
                    job("build", "skipped"),
                    job("compare", "skipped"),
                ],
            ),
        ]
        self.assertEqual(merge.check_ci([], configs, runs, 4, "s", 5, "b"), 2)
        runs[1]["jobs"][0]["conclusion"] = "skipped"
        with self.assertRaises(ValueError):
            merge.check_ci([], configs, runs, 4, "s", 5, "b")
