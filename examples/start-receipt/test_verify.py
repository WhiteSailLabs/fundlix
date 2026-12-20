"""Offline exercise. Run with python3 -I -B test_verify.py."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from verify import verify

APPROVED = "b" * 64


def fixture(now):
    request = dict(environment="stage", issue=42, created=now - 20, nonce="a" * 64)
    role = dict(version="2.0.3", sha256=APPROVED, ready=True)
    receipt = dict(environment="stage", issue=42, observed=now - 1,
                   nonceHash=hashlib.sha256(request["nonce"].encode()).hexdigest(),
                   web=role.copy(), worker=role.copy(), leases=1,
                   started=["worker"], result="started")
    return request, receipt


class ReceiptTest(unittest.TestCase):
    def setUp(self):
        self.request, self.receipt = fixture(1000)

    def test_start_and_noop(self):
        for roles in (["worker"], ["web"], ["web", "worker"], []):
            result = "started" if roles else "already-running"
            receipt = dict(self.receipt, started=roles, result=result)
            self.assertEqual(verify(self.request, receipt, APPROVED, 1000), result)

    def test_reused_issue_with_new_challenge(self):
        with self.assertRaisesRegex(ValueError, "challenge"):
            verify(dict(self.request, nonce="c" * 64), self.receipt, APPROVED, 1000)

    def test_bad_observations(self):
        for key, value in [
            ("issue", 41), ("environment", "production"), ("observed", 979),
            ("observed", 1001), ("leases", True), ("leases", 0), ("leases", 2),
            ("started", []), ("started", ["web", "web"]), ("extra", 1),
            ("worker", dict(self.receipt["worker"], ready=1)),
            ("worker", dict(self.receipt["worker"], version="2.0.2")),
            ("web", dict(self.receipt["web"], sha256="c" * 64)),
        ]:
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                verify(self.request, {**self.receipt, key: value}, APPROVED, 1000)

    def test_independent_approval_and_expiry(self):
        with self.assertRaisesRegex(ValueError, "approval"):
            verify(self.request, self.receipt, "", 1000)
        with self.assertRaisesRegex(ValueError, "artifact"):
            verify(self.request, self.receipt, "c" * 64, 1000)
        with self.assertRaisesRegex(ValueError, "window"):
            verify(self.request, self.receipt, APPROVED, 1881)

    def test_cli(self):
        request, receipt = fixture(int(time.time()))
        valid = json.dumps(receipt)
        with tempfile.TemporaryDirectory() as folder:
            a, b = Path(folder) / "request.json", Path(folder) / "receipt.json"
            a.write_text(json.dumps(request), encoding="utf-8")
            for data, ok in [(valid, True), ('{"leases":1,' + valid[1:], False),
                             ("secret" * 1500, False), ("invalid", False)]:
                b.write_text(data, encoding="utf-8")
                run = subprocess.run([sys.executable, "-I", "-B", str(HERE / "verify.py"),
                                      str(a), str(b), APPROVED], cwd=folder,
                                     text=True, capture_output=True, check=False)
                self.assertEqual((run.returncode, run.stdout, run.stderr),
                                 (0, "started\n", "") if ok else (1, "", "unconfirmed\n"))


if __name__ == "__main__":
    unittest.main()
