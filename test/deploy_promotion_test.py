import datetime as dt
import fcntl
import importlib.util
import json
import os
from pathlib import Path
from unittest.mock import patch
import subprocess
import sys
import tempfile
import unittest

import deploy_rehearsal_test as reviewed

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/deploy/promote-hosted-release.py"
spec = importlib.util.spec_from_file_location("promote", SCRIPT)
cli = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cli)
cli.load_contract()
NOW = dt.datetime(2031, 1, 2, 3, 4, tzinfo=dt.timezone.utc)


class PromotionTests(unittest.TestCase):
    def setUp(self):
        # Use the existing reviewed #654 fixtures, never a credential or actual daemon.
        self.fixture = reviewed.HostedRehearsalTests()
        self.fixture.setUp()
        p = self.fixture.profile
        p["evidence"] = "trusted-local-supervisor"
        t = NOW.strftime(cli.TS)
        self.snap = {"schema": cli.SNAPSHOT, "generation": "7"*64, "observedAt": t,
                     "stageAcceptedAt": t, "lease": {"stage": "single", "production": "single"}, "profile": p, "intent": None}
        self.pins = {"tag": p["release"]["tag"], "tagCommit": "9"*40, "identity": self.fixture.release}
        # Offline temp fixtures live beneath the test's checkout, not /tmp.
        work = tempfile.TemporaryDirectory(dir=SCRIPT.parents[2])
        self.addCleanup(work.cleanup)
        self.cfg = {"controlDir": Path(work.name)}
        self.verified = []
        self.ops = []
        self.applies = 0
        self.apply_response = self.success
        self.events = []

    def verify(self, cfg, pins, work):
        self.verified.append(pins)
        self.assertEqual(cfg, self.cfg)
        self.assertEqual(work.parent, cfg["controlDir"])

    def adopt(self, env):
        row = self.snap["profile"][env]
        for role in ("web", "worker"):
            row["observation"][role]["identity"] = self.pins["identity"]
        row["installed"] = self.pins["identity"]

    def success(self, request, work):
        self.assertEqual(request["generation"], self.snap["generation"])
        self.assertEqual(request["verifiedBundle"], str(work))
        self.assertEqual(cli.read_secure(work.parent / (request["environment"] + ".intent.json"))["state"], "pending")
        self.adopt(request["environment"])
        return {}

    def invoke(self, cfg, op, request, work):
        self.ops.append(op)
        self.assertEqual(request["tagCommit"], self.pins["tagCommit"])
        if op == "apply":
            self.applies += 1
            return self.apply_response(request, work)
        return self.snap

    def run_mode(self, mode, env=None, verify=None):
        return cli.operate(self.cfg, self.pins, mode, env, now=lambda: NOW,
                           verify=verify or self.verify, invoke=self.invoke, out=self.events.append)

    def test_aggregate_preflight_detects_both_missing_slots_without_apply(self):
        profile = self.snap["profile"]
        roles = profile["configuration"]["inventory"]
        roles["stage"]["roles"]["web"]["slots"]["native-model"] = "missing"
        roles["production"]["roles"]["worker"]["slots"]["native-model"] = "empty"
        d = self.run_mode("preflight")
        self.assertEqual(d["configurationDiagnostics"]["stage"][0]["code"], "HOSTED_REQUIRED_SLOT_MISSING")
        self.assertEqual(d["configurationDiagnostics"]["production"][0]["code"], "HOSTED_REQUIRED_SLOT_EMPTY")
        self.assertEqual(self.ops, ["inspect"])
        self.assertFalse(list(self.cfg["controlDir"].glob("*.intent.json")))

    def test_prod_fails_closed_for_stale_proof_unknown_lease_or_missing_tool(self):
        cases = (
            (("stageAcceptedAt", "2000-01-02T00:00:00Z"), "HOSTED_STAGE_NOT_ACCEPTED"),
            (("lease", {"stage": "unknown", "production": "single"}), "HOSTED_STAGE_NOT_ACCEPTED"),
            (("lease", {"stage": "single", "production": "unknown"}), "HOSTED_LEASE_UNVERIFIED"),
        )
        for (key, val), code in cases:
            with self.subTest(key=key, val=val):
                prior, self.snap[key] = self.snap[key], val
                self.assertEqual(self.run_mode("apply", "production")["code"], code)
                self.snap[key] = prior
        self.snap["profile"]["acceptance"]["tool"] = "not-verified"
        self.assertEqual(self.run_mode("apply", "production")["code"], "HOSTED_STAGE_NOT_ACCEPTED")
        self.assertEqual(self.applies, 0)

    def test_stage_same_archive_live_then_requires_separate_real_acceptance(self):
        p = self.snap["profile"]
        p["stage"] = self.fixture.environment(self.fixture.identity("2.0.2", "b"), "1")
        p["stage"]["installed"] = None
        p["acceptance"] = None
        change = self.run_mode("apply", "stage")
        self.assertEqual(change["stage"]["state"], "awaiting-acceptance")
        self.assertEqual(change["production"]["code"], "HOSTED_STAGE_NOT_ACCEPTED")
        # Genuine supervisor completion is simulated by the fixture here.
        p["acceptance"] = self.fixture.proof(p["stage"])
        prod = self.run_mode("apply", "production")
        self.assertEqual(prod["production"]["state"], "applied")
        self.assertEqual(prod["production"]["actual"]["worker"]["archiveSha256"], self.pins["identity"]["archiveSha256"])
        self.assertEqual(prod["stage"]["actual"]["web"]["archiveSha256"], self.pins["identity"]["archiveSha256"])
        self.assertEqual(self.run_mode("apply", "production")["phase"], "no-apply")
        self.assertEqual(self.applies, 2)

    def test_lock_contention_blocks_before_verify_or_apply(self):
        lock_path = self.cfg["controlDir"] / "production.lock"
        with os.fdopen(os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600), "wb") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with self.assertRaisesRegex(cli.Stop, "DEPLOYMENT_ALREADY_RUNNING"):
                self.run_mode("apply", "production")
        self.assertEqual((len(self.verified), self.applies), (0, 0))

    def test_timeout_leaves_intent_and_only_same_candidate_readback_reconciles(self):
        def time_out(_req, _work):
            raise subprocess.TimeoutExpired("a test with a fake secret", 0.1)
        self.apply_response = time_out
        r = self.run_mode("apply", "production")
        self.assertEqual(r["phase"], "observe-only")
        self.assertNotIn("fake secret", json.dumps(self.events))
        self.assertEqual(self.run_mode("apply", "production")["code"], "UNRESOLVED_PRIOR_DEPLOYMENT")
        self.adopt("production")  # delayed completion proven by actual readback contract
        self.assertEqual(self.run_mode("apply", "production")["production"]["state"], "applied")
        self.assertEqual(self.applies, 1)

    def test_prior_cas_must_positively_confirm_same_request_before_rechecking(self):
        def reject(req, work):
            self.snap["intent"] = {
                **{k: req[k] for k in ("environment", "requestId", "release", "tagCommit")},
                "state": "cas-rejected-before-effects"}
            raise cli.Stop("STALE_GENERATION")
        self.apply_response = reject
        r = self.run_mode("apply", "production")
        self.assertEqual(r["code"], "HOSTED_APPLY_RESULT_UNCONFIRMED")
        recorded = self.snap["intent"].copy()
        self.snap["intent"]["requestId"] = "f"*64
        self.assertEqual(self.run_mode("apply", "production")["code"], "UNRESOLVED_PRIOR_DEPLOYMENT")
        self.snap["intent"] = recorded
        self.snap["generation"] = "a"*64
        self.apply_response = self.success
        self.assertEqual(self.run_mode("apply", "production")["production"]["state"], "applied")
        self.assertEqual(self.applies, 2)

    def test_expired_observation_refuses_any_change(self):
        self.snap["observedAt"] = "2000-01-01T00:00:00Z"
        with self.assertRaisesRegex(cli.Stop, "HOSTED_SUPERVISOR_OBSERVATION_UNAVAILABLE"):
            self.run_mode("apply", "production")
        self.assertEqual(self.applies, 0)

    def test_nonzero_apply_does_not_override_complete_post_readback(self):
        def exits_after_acting(req, _work):
            self.adopt(req["environment"])
            raise cli.Stop("NONZERO")
        self.apply_response = exits_after_acting
        self.assertEqual(self.run_mode("apply", "production")["production"]["state"], "applied")
        self.assertEqual(self.applies, 1)

    def test_duplicate_previously_applied_not_replayed_if_service_later_disappears(self):
        self.assertEqual(self.run_mode("apply", "production")["production"]["state"], "applied")
        view = self.snap["profile"]["production"]["observation"]
        view.update(web=None, worker=None, schedulers=0, activation=None)
        self.snap["lease"]["production"] = "none"
        self.assertEqual(self.run_mode("apply", "production")["code"], "PREVIOUS_DEPLOYMENT_CHANGED_REOBSERVE")
        self.assertEqual(self.applies, 1)

    def test_bad_bytes_short_circuit_before_supervisor(self):
        def corrupted(*_):
            raise cli.Stop("OFFICIAL_ASSET_DIGEST_MISMATCH")
        with self.assertRaisesRegex(cli.Stop, "OFFICIAL_ASSET_DIGEST_MISMATCH"):
            self.run_mode("apply", "production", corrupted)
        self.assertEqual(self.ops, [])

    def test_multiple_scheduler_and_synthetic_input_cannot_activate(self):
        self.snap["profile"]["production"]["observation"]["schedulers"] = 2
        self.assertEqual(self.run_mode("apply", "production")["code"], "HOSTED_MULTIPLE_SCHEDULERS")
        self.snap["profile"]["evidence"] = "synthetic"
        with self.assertRaisesRegex(cli.Stop, "HOSTED_SUPERVISOR_RELEASE_MISMATCH"):
            self.run_mode("apply", "production")
        self.assertEqual(self.applies, 0)

    def test_published_tag_and_packaged_identity_are_separate_actual_checks(self):
        p = self.pins
        name = p["tag"]
        root = "https://github.com/hpoenixf/fundlix/releases/download/" + name + "/"
        archive = {"name": cli.ASSET, "browser_download_url": root + cli.ASSET, "state": "uploaded",
                   "size": 1024, "digest": "sha256:" + p["identity"]["archiveSha256"]}
        checksums = {"name": cli.SUMS, "browser_download_url": root + cli.SUMS, "state": "uploaded", "size": 91}
        ref = {"ref": "refs/tags/" + name, "object": {"type": "tag", "sha": "8"*40}}
        responses = {
            "releases/tags/" + name: {"tag_name": name, "draft": False, "prerelease": False,
                                      "assets": [archive, checksums]},
            "git/ref/tags/" + name: ref,
            "git/tags/" + "8"*40: {"sha": "8"*40, "tag": name, "object": {"type": "commit", "sha": p["tagCommit"]}},
        }
        self.assertNotEqual(p["tagCommit"], p["identity"]["commit"])
        self.assertEqual(cli.verify_release_metadata(p, responses.__getitem__), (root, {cli.ASSET: 1024, cli.SUMS: 91}))
        with self.assertRaisesRegex(cli.Stop, "RELEASE_TAG_MISMATCH"):
            cli.verify_release_metadata({**p, "tagCommit": p["identity"]["commit"]}, responses.__getitem__)
        archive["browser_download_url"] = "https://other.invalid/" + cli.ASSET
        with self.assertRaisesRegex(cli.Stop, "OFFICIAL_ASSET_INVALID"):
            cli.verify_release_metadata(p, responses.__getitem__)

    def test_later_version_proof_remains_bound_to_current_version(self):
        p = self.snap["profile"]
        previous = p["acceptance"].copy()
        self.fixture.release = self.fixture.identity("12.34.56", "f")
        p["stage"] = self.fixture.environment(self.fixture.release, "1")
        p["production"] = self.fixture.environment(self.fixture.identity("12.34.55", "e"), "6")
        p["production"]["installed"] = self.fixture.release
        p["release"] = {**p["release"], "tag": "v12.34.56", "identity": self.fixture.release}
        self.pins = {**self.pins, "tag": "v12.34.56", "identity": self.fixture.release}
        p["configuration"] = self.fixture.configuration(p["stage"], p["production"])
        p["acceptance"] = previous
        self.assertEqual(self.run_mode("apply", "production")["code"], "HOSTED_STAGE_NOT_ACCEPTED")
        p["acceptance"] = self.fixture.proof(p["stage"])
        self.assertEqual(self.run_mode("apply", "production")["production"]["state"], "applied")

    def test_exit_status_cannot_claim_success_with_unresolved_intent(self):
        result = {"phase": "observe-only", "production": {"state": "applied"}}
        self.assertEqual(cli.result_code(result, "apply", "production"), 3)
        result["phase"] = "no-apply"
        self.assertEqual(cli.result_code(result, "apply", "production"), 0)

    def test_approved_release_request_requires_private_mode_and_exact_typed_shape(self):
        request = self.cfg["controlDir"] / "approved.json"
        request.write_bytes(cli.json_bytes({"schema": cli.RELEASE_REQUEST, **self.pins}))
        request.chmod(0o644)
        with self.assertRaisesRegex(cli.Stop, "UNSAFE_PRIVATE_FILE"):
            cli.approved_release(request)
        request.chmod(0o600)
        self.assertEqual(cli.approved_release(request), self.pins)
        request.write_bytes(cli.json_bytes({"schema": cli.RELEASE_REQUEST, **self.pins, "extra": "not allowed"}))
        with self.assertRaisesRegex(cli.Stop, "STABLE_EXACT_VERSION_REQUIRED"):
            cli.approved_release(request)

    def test_managed_apply_rejects_caller_selected_paths(self):
        base = [sys.executable, "-I", "-B", str(SCRIPT), "apply", "--environment", "stage", "--version", "v2.0.3"]
        for arg in ("--registration", "--request", "--sha256", "--tag"):
            p = subprocess.run(base + [arg, "fake-allow"], capture_output=True, text=True, timeout=5)
            self.assertEqual(p.returncode, 2)
            self.assertEqual(json.loads(p.stdout)["code"], "DEPLOYMENT_ARGUMENTS_INVALID")
        # Even a caller-owned copy of the unmodified code cannot use its own adjacent binding.
        p = subprocess.run(base, capture_output=True, text=True, timeout=5)
        self.assertEqual(p.returncode, 2)
        self.assertIn(json.loads(p.stdout)["code"], ("UNSAFE_REGISTERED_PATH", "USE_ISOLATED_MANAGED_DEPLOYMENT_IDENTITY"))

    def test_stage_registration_cannot_apply_production_before_looking_up_release(self):
        slot = {"schema": cli.APPLY_REGISTRATION, "environment": "stage", "requesterUid": 18,
                "controlDir": "/ignored", "approvedDir": "/ignored", "supervisor": {}, "installer": {}}
        class Flags:
            isolated = True
        with patch.object(cli.sys, "flags", Flags()), patch.object(cli.os, "geteuid", return_value=18), \
             patch.object(cli, "fixed_path", side_effect=lambda p, **kw: Path(p)) as paths, \
             patch.object(cli, "read_secure", return_value=slot), patch.object(cli, "approved_release") as requests:
            with self.assertRaisesRegex(cli.Stop, "MANAGED_ENVIRONMENT_NOT_AUTHORIZED"):
                cli.managed_release("v2.0.3", "production")
            requests.assert_not_called()
            self.assertEqual(paths.call_args_list[-1].args[0].name, "apply-registration.json")
            self.assertTrue(all(c.kwargs["root_owned"] for c in paths.call_args_list))

    def test_failed_post_apply_inspection_is_observe_only_with_same_request_id(self):
        def apply_and_break_readback(req, work):
            self.adopt(req["environment"])
            return {}
        def upstream(cfg, op, request, work):
            if op == "inspect" and self.applies:
                raise cli.Stop("CLIENT_NOT_AVAILABLE")
            return original(cfg, op, request, work)
        original = self.invoke
        self.apply_response = apply_and_break_readback
        self.invoke = upstream
        result = self.run_mode("apply", "production")
        journal = cli.read_secure(self.cfg["controlDir"] / "production.intent.json")
        self.assertEqual((result["phase"], result["code"], result["requestId"]),
                         ("observe-only", "HOSTED_POST_READBACK_UNAVAILABLE", journal["requestId"]))
        self.assertEqual((self.applies, journal["state"]), (1, "pending"))

    def test_parser_redacts_invalid_argument_value(self):
        args = [sys.executable, "-B", str(SCRIPT), "apply", "--environment", "do-not-log-me"]
        process = subprocess.run(args, capture_output=True, text=True, timeout=5)
        self.assertEqual(process.returncode, 2)
        self.assertEqual(json.loads(process.stdout)["code"], "DEPLOYMENT_ARGUMENTS_INVALID")
        self.assertNotIn("do-not-log-me", process.stdout + process.stderr)


class TransportTests(unittest.TestCase):
    def test_rate_limit_and_token_scope(self):
        from io import BytesIO
        with patch.dict(os.environ, GITHUB_TOKEN="synthetic"), patch.object(cli.urllib.request, "build_opener") as factory:
            send = factory.return_value.open
            for code, headers, reason in [(429, {}, "RATE_LIMITED"), (403, {"X-RateLimit-Remaining":"0"}, "RATE_LIMITED"),
                                          (403, {}, "ACCESS_DENIED")]:
                send.side_effect = cli.urllib.error.HTTPError("url", code, "", headers, BytesIO())
                with self.assertRaisesRegex(cli.Stop, reason):
                    cli.api_json("releases/latest")
                self.assertEqual(send.call_args.args[0].get_header("Authorization"), "Bearer synthetic")
            send.side_effect = None
            cli.public_stream("https://github.com/" + cli.REPO + "/releases/download/v1/example")
            self.assertFalse(send.call_args.args[0].has_header("Authorization"))

    def test_stderr_never_includes_adapter_text(self):
        from io import StringIO
        with tempfile.TemporaryDirectory() as tmp, patch.object(sys, "stderr", new_callable=StringIO) as output:
            rc, _ = cli.call([sys.executable, "-c", "import sys;sys.stderr.write('Permission denied secret');sys.exit(2)"], cwd=tmp)
            self.assertEqual(rc, 2)
            self.assertIn("stderr=permission", output.getvalue())
            self.assertNotIn("secret", output.getvalue())


if __name__ == "__main__":
    unittest.main()
