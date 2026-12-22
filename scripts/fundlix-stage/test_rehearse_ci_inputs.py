"""Exercise the opt-in candidate-only CLI against isolated synthetic archives."""
import collections
import gzip
import io
import json
import os
import subprocess
import sys
import tarfile
import unittest
from pathlib import Path
from zipfile import ZipFile

import test_stage_handoff as fixture

HERE = Path(__file__).resolve().parent


class Rehearsal(unittest.TestCase):
    def setUp(self):
        self.h = fixture.StageHandoff()
        self.h.setUp()
        self.addCleanup(self.h.doCleanups)
        self.h.bundle.pop("stage", None)
        self.bundle = self.h.root / "bundle.json"
        self.make_tar()

    def make_tar(self, commit=None, duplicate=False):
        draft = self.h.bundle
        cand = draft["candidate"]
        receipt = (
            f"version={cand['version']}\ncommit={commit or cand['sha']}\n"
            f"tree={cand['tree']}\nplatform=linux/x64\n"
        ).encode()
        tar = io.BytesIO()
        with tarfile.open(fileobj=tar, mode="w") as out:
            for _ in range(2 if duplicate else 1):
                item = tarfile.TarInfo("release.receipt")
                item.size = len(receipt)
                out.addfile(item, io.BytesIO(receipt))
        archive = gzip.compress(tar.getvalue(), mtime=0)
        outer = io.BytesIO()
        with ZipFile(outer, "w") as out:
            out.writestr("fundlix-linux-x64.tar.gz", archive)
            out.writestr("SHA256SUMS", f"{fixture.sha(archive)}  fundlix-linux-x64.tar.gz\n")
        for kind, data in (("tar", archive), ("zip", outer.getvalue())):
            ref = draft["files"][kind]
            (self.h.root / ref["path"]).write_bytes(data)
            ref["sha256"] = fixture.sha(data)
        draft["artifact"]["tarSha256"] = draft["files"]["tar"]["sha256"]
        draft["artifact"]["zipSha256"] = draft["files"]["zip"]["sha256"]
        draft["coldInstall"]["tarSha256"] = draft["files"]["tar"]["sha256"]
        self.save()

    def save(self):
        self.bundle.write_bytes(fixture.js(self.h.bundle))

    def invoke(self, extra=None, expected=None):
        draft = self.h.bundle
        args = [
            "--evidence-dir", str(self.h.root),
            "--candidate-sha", draft["candidate"]["sha"],
            "--actions-zip-sha256", draft["artifact"]["zipSha256"],
            "--frozen-plan-sha256", expected or draft["files"]["plan"]["sha256"],
        ]
        result = subprocess.run(
            [sys.executable, "-B", str(HERE / "rehearse-ci-inputs.py"), *args, *(extra or [])],
            env={"PATH": os.defpath},
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.stderr, "")
        self.assertNotIn(str(self.h.root), result.stdout)
        self.assertNotIn("PUBLIC_SYNTHETIC_PROMPT", result.stdout)
        self.assertNotIn("private_bad_argument", result.stdout)
        self.assertEqual(len(result.stdout.splitlines()), 1)
        receipt = json.loads(result.stdout)
        self.assertFalse(receipt["willDispatch"])
        self.assertFalse(receipt["releaseAuthorized"])
        self.assertCountEqual(receipt["liveCounts"].values(), [None] * 3)
        return result.returncode, receipt

    def assert_blocked(self, expected_code, **kwargs):
        status, body = self.invoke(**kwargs)
        self.assertEqual(status, 2)
        self.assertEqual(body["blocker"], expected_code)
        self.assertEqual(body["checks"], {"passed": 0, "failed": 1})
        self.assertNotIn("binding", body)

    def test_repeat_deterministically_same_digest_across_versions(self):
        for version in ("11.2.5", "2.6.1"):
            draft = self.h.bundle
            draft["candidate"]["version"] = version
            draft["candidate"]["branch"] = "release/" + version
            plan = self.h.root / draft["files"]["plan"]["path"]
            data = json.loads(plan.read_bytes())
            data["version"] = version
            plan.write_bytes(fixture.js(data))
            draft["files"]["plan"]["sha256"] = fixture.sha(plan.read_bytes())
            self.make_tar()
            status, body = self.invoke()
            self.assertEqual(status, 0)
            self.assertEqual(body["checks"], {"passed": 1, "failed": 0})
            self.assertEqual(body["freeze"], {"fixed": 3, "seeded": 3, "change": 4})
            self.assertEqual(body["binding"]["version"], version)
            self.assertEqual(body["binding"]["planSha256"], draft["files"]["plan"]["sha256"])
            self.assertEqual(body["binding"]["archiveSha256"], draft["artifact"]["zipSha256"])
            self.assertEqual(body["binding"]["tarSha256"], draft["artifact"]["tarSha256"])
            self.assertEqual(self.invoke(), (status, body))

    def test_bad_binding_redacted_bad_arguments_and_tampered_archive(self):
        self.assert_blocked("EXPECTED_BINDING_MISMATCH", expected="f" * 64)
        self.assert_blocked("INVALID_ARGUMENTS", extra=["--private_bad_argument"])
        (self.h.root / "fundlix-linux-x64.tar.gz").write_bytes(b"private_bad_argument")
        self.assert_blocked("EVIDENCE_DIGEST_MISMATCH")

    def test_receipt_identity_and_duplicate_rejected_even_with_updated_digest(self):
        self.make_tar(commit="e" * 40)
        self.assert_blocked("RELEASE_RECEIPT_MISMATCH")
        self.make_tar(duplicate=True)
        self.assert_blocked("INVALID_RELEASE_RECEIPT_MEMBER")

    def test_changed_freeze_group_and_live_fields_are_rejected(self):
        draft = self.h.bundle
        for forbidden in ("stage", "unsentSnapshot"):
            draft[forbidden] = {"private_bad_argument": True}
            self.save()
            self.assert_blocked("NOT_A_CANDIDATE_ONLY_BUNDLE")
            del draft[forbidden]
        plan = self.h.root / draft["files"]["plan"]["path"]
        data = json.loads(plan.read_bytes())
        groups = collections.Counter(row["group"] for row in data["cases"])
        self.assertEqual(groups, {"fixed": 3, "seeded": 3, "change": 4})
        data["cases"][0]["group"] = "seeded"
        plan.write_bytes(fixture.js(data))
        draft["files"]["plan"]["sha256"] = fixture.sha(plan.read_bytes())
        self.save()
        self.assert_blocked("NOT_3_3_4")
