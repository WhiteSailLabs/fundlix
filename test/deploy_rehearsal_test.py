import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/deploy/rehearse-open-release.py"
spec = importlib.util.spec_from_file_location("rehearse_release", SCRIPT)
drill = importlib.util.module_from_spec(spec)
spec.loader.exec_module(drill)


class RehearsalTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.previous = {"artifact": "previous", "config": "previous.json"}
        self.candidate = {"artifact": "candidate", "config": "changed.json"}

    def current(self):
        return drill.current(self.root)["active"]

    def test_rehearsal_refuses_unqualified_node_before_opening_either_archive(self):
        for version in ("26.11.1", "26.15.0", "26.15.2", "24.12.0"):
            with self.subTest(version=version), patch.object(drill.subprocess, "check_output",
                    return_value=json.dumps({"version": version, "platform": "linux/x64"})), \
                    patch.object(drill, "install") as install:
                with self.assertRaisesRegex(drill.RehearsalError, "unqualified Node"):
                    drill.rehearse(self.root, ["previous"], ["candidate"])
                install.assert_not_called()
                self.assertFalse((self.root / "releases").exists())

    def test_pinned_node_still_checks_the_previous_archive(self):
        runtime = {"version": "26.15.1", "platform": "linux/x64"}
        with patch.object(drill.subprocess, "check_output", return_value=json.dumps(runtime)), \
                patch.object(drill, "install", side_effect=drill.RehearsalError("bad receipt")) as install:
            with self.assertRaisesRegex(drill.RehearsalError, "bad receipt"):
                drill.rehearse(self.root, ["previous"], ["candidate"])
            install.assert_called_once_with(self.root / "releases", "previous", runtime)

    def test_digest_mismatch_before_unpack(self):
        archive = self.root / "release.tar.gz"
        archive.write_bytes(b"damaged artifact")
        expected = "0" * 64
        with self.assertRaisesRegex(drill.RehearsalError, "artifact digest mismatch"):
            drill.install(self.root, archive, "a" * 40, "b" * 40, expected, {})
        self.assertFalse((self.root / expected).exists())

    def test_digest_alone_cannot_substitute_for_an_approved_source_tree(self):
        archive = self.root / "release.tar.gz"
        lock = b"{}"
        receipt = ("commit=" + "a" * 40 + "\ntree=" + "b" * 40
                   + "\nnode=26.11.1\nplatform=linux/x64\nlock_sha256="
                   + hashlib.sha256(lock).hexdigest() + "\n").encode()
        with tarfile.open(archive, "w:gz") as package:
            for name, data in (("package-lock.json", lock), ("release.receipt", receipt)):
                member = tarfile.TarInfo(name)
                member.size = len(data)
                package.addfile(member, io.BytesIO(data))
        with self.assertRaisesRegex(drill.RehearsalError, "release receipt mismatch: tree"):
            drill.install(self.root, archive, "a" * 40, "c" * 40,
                          hashlib.sha256(archive.read_bytes()).hexdigest(),
                          {"version": "26.11.1", "platform": "linux/x64"})

    def test_fixture_config_preserves_artifact_address_and_bytes_digest(self):
        artifact = "artifact:sha256:" + "a" * 64
        checksum = "b" * 64
        host = self.root / "fixture"
        directory = host / "state" / "run-synthetic"
        output = {"mode": "fixture", "cases": [{"caseId": "T1", "status": "completed",
                  "directory": str(directory.resolve()), "receipt": {"artifactId": artifact,
                  "sha256": checksum}}]}
        with patch.object(drill.subprocess, "run") as cli:
            cli.return_value.stdout = json.dumps(output)
            config = drill.seed(host, self.root / "release", "T1", "node", {})
        self.assertEqual(config["artifactId"], artifact)
        self.assertEqual(config["report"], checksum)

    def test_failed_activation_restarts_the_previous_code_and_config(self):
        drill.switch(self.root, self.previous)
        probed = []
        def health(_host):
            selected = self.current()
            probed.append(selected)
            if selected == self.candidate:
                raise drill.ReaderStartError("candidate refused")
            return selected
        with self.assertRaisesRegex(drill.ReaderStartError, "candidate refused"):
            drill.activate(self.root, self.candidate, health)
        self.assertEqual([self.candidate, self.previous], probed)
        self.assertEqual(self.previous, self.current())

    def test_unhealthy_rollback_is_reported_separately(self):
        drill.switch(self.root, self.previous)
        def unhealthy(_host):
            raise drill.ReaderStartError("reader failed")
        with self.assertRaisesRegex(drill.RehearsalError, "rollback health check failed") as caught:
            drill.activate(self.root, self.candidate, unhealthy)
        self.assertNotIsInstance(caught.exception, drill.ReaderStartError)

    def test_cold_recovery_after_process_death_uses_the_saved_previous_binding(self):
        drill.switch(self.root, self.previous)
        probed = []
        def health(_host):
            probed.append(self.current())
            return self.current()
        drill.interrupt_activation(self.root, self.candidate, self.previous, health)
        self.assertEqual(probed, [self.previous])
        self.assertEqual(drill.current(self.root), {"active": self.previous})

    def test_failed_recovery_stays_pending_until_a_subsequent_healthy_start(self):
        drill.switch(self.root, self.candidate, pending=True, fallback=self.previous)
        with self.assertRaisesRegex(drill.RehearsalError, "rollback health check failed"):
            drill.recover(self.root, lambda _host: self.candidate)
        self.assertEqual(drill.current(self.root)["pending"]["fallback"], self.previous)
        self.assertEqual(drill.recover(self.root, lambda _host: self.current()), self.previous)
        self.assertEqual(drill.current(self.root), {"active": self.previous})

    def test_first_boot_failure_leaves_no_active_binding(self):
        with self.assertRaisesRegex(drill.RehearsalError, "identity mismatch"):
            drill.activate(self.root, self.candidate, lambda _host: self.previous)
        self.assertFalse((self.root / "current.json").exists())


class HostedRehearsalTests(unittest.TestCase):
    def setUp(self):
        self.release = self.identity("2.0.3", "a")
        old = self.identity("2.0.2", "b")
        stage = self.environment(self.release, "1")
        prod = self.environment(old, "6")
        prod["installed"] = self.release
        self.profile = dict(schema=drill.HOSTED_PROFILE, evidence="synthetic",
                            release=dict(tag="v2.0.3", asset="fundlix-linux-x64.tar.gz",
                                         checksumAsset="SHA256SUMS", identity=self.release),
                            stage=stage, production=prod, acceptance=self.proof(stage))

    @staticmethod
    def identity(version, digest):
        return dict(schema="fundlix-installed-release@1", version=version,
                    commit=digest*40, tree=digest*40, archiveSha256=digest*64)

    @staticmethod
    def environment(identity, seed):
        binding = dict(configuration=seed*64, project=seed*63+"c", database=seed*63+"d")
        return dict(supervisor="fixed", binding=binding, installed=identity, journal="none",
                    observation=dict(complete=True, activation=seed*63+"e",
                                     web=dict(role="web", mode="live", identity=identity),
                                     worker=dict(role="scheduled-worker", mode="live", identity=identity),
                                     schedulers=1, legacyServices=0, queue="clear"))

    def proof(self, stage):
        return dict(environment="stage", identity=self.release, **stage["binding"],
                    activation=stage["observation"]["activation"], login="authenticated-account",
                    model="native-original", tool="observed-return", data="observed-return",
                    schedule="completed-without-mail", testEmails=0)

    def check(self):
        return drill.assess_hosted_rehearsal(self.profile)

    def test_two_environments_one_archive_then_idempotent_applied_after_reobservation(self):
        first = self.check()
        self.assertIs(first["willMutate"], False)
        self.assertTrue(first["stageAccepted"])
        self.assertEqual(first["stage"]["code"], "HOSTED_ALREADY_APPLIED")
        self.assertEqual(first["production"]["code"], "HOSTED_ACTIVATION_READY")
        self.assertEqual(first["production"]["actual"]["web"]["version"], "2.0.2")
        self.profile["production"]["journal"] = "unresolved"
        pending = self.check()["production"]
        self.assertEqual((pending["state"], pending["next"]), ("unknown", "REOBSERVE_SAME_DEPLOYMENT"))
        for key in ("web", "worker"):
            self.profile["production"]["observation"][key]["identity"] = self.release
        applied = self.check()
        self.assertEqual(applied["production"]["code"], "HOSTED_ALREADY_APPLIED")
        self.assertEqual(applied["production"]["actual"]["worker"]["archiveSha256"],
                         self.release["archiveSha256"])
        self.assertEqual(applied, self.check())

    def test_future_version_not_hardcoded_and_missing_activation_cannot_count(self):
        self.release = self.identity("12.34.56", "f")
        self.profile["release"].update(tag="v12.34.56", identity=self.release)
        self.profile["stage"] = self.environment(self.release, "1")
        self.profile["production"] = self.environment(self.release, "6")
        self.profile["acceptance"] = self.proof(self.profile["stage"])
        self.assertTrue(self.check()["stageAccepted"])
        self.assertEqual(self.check()["production"]["code"], "HOSTED_ALREADY_APPLIED")
        self.profile["production"]["observation"]["activation"] = None
        self.assertEqual(self.check()["production"]["state"], "unknown")
        self.profile["release"].update(tag="v012.34.56", identity=self.identity("012.34.56", "f"))
        with self.assertRaisesRegex(drill.RehearsalError, "HOSTED_OFFICIAL_ASSET_IDENTITY_REQUIRED"):
            self.check()

    def test_stage_acceptance_requires_each_observed_fact_same_profile_and_no_email(self):
        required = dict(login="not-authenticated", model="text-only-smoke", tool="model-said-so",
                        data="fixture", schedule="not-run", testEmails=1, activation="c"*64,
                        database="d"*64, configuration="c"*64, project="e"*64, environment="production",
                        identity=self.identity("2.0.3", "b"))
        original = self.profile["acceptance"]
        for key, value in required.items():
            with self.subTest(key=key):
                self.profile["acceptance"] = {**original, key: value}
                result = self.check()
                self.assertFalse(result["stageAccepted"])
                self.assertEqual(result["stage"]["code"], "HOSTED_STAGE_ACCEPTANCE_REQUIRED")
                self.assertEqual(result["production"]["code"], "HOSTED_STAGE_NOT_ACCEPTED")
        self.profile["acceptance"] = None
        self.assertFalse(self.check()["stageAccepted"])

    def test_missing_configuration_or_supervisor_second_worker_and_no_offline_fallback(self):
        for key, value, code in (
            ("supervisor", "missing", "HOSTED_SUPERVISOR_REQUIRED"),
            ("binding", None, "HOSTED_CONFIGURATION_MISSING"),
        ):
            with self.subTest(key=key), patch.dict(self.profile["production"], {key: value}):
                self.assertEqual(self.check()["production"]["code"], code)
        obs = self.profile["production"]["observation"]
        for key, value, code in (
            ("schedulers", 2, "HOSTED_MULTIPLE_SCHEDULERS"),
            ("legacyServices", 1, "HOSTED_LEGACY_ACTIVE"),
            ("queue", "unknown", "HOSTED_QUEUE_NOT_QUIESCENT"),
            ("complete", False, "HOSTED_READBACK_INCOMPLETE"),
        ):
            with self.subTest(key=key), patch.dict(obs, {key: value}):
                self.assertEqual(self.check()["production"]["code"], code)
        with patch.dict(obs["worker"], {"mode": "offline"}):
            self.assertEqual(self.check()["production"]["code"], "HOSTED_OFFLINE_FORBIDDEN")
        with patch.dict(self.profile["production"]["binding"], {"database": self.profile["stage"]["binding"]["database"]}):
            with self.assertRaisesRegex(drill.RehearsalError, "HOSTED_ENVIRONMENTS_NOT_ISOLATED"):
                self.check()

    def test_missing_package_digest_mismatch_partial_identity_and_downgrade_fail_closed(self):
        prod = self.profile["production"]
        for installed, code in ((None, "HOSTED_INSTALL_REQUIRED"),
                                (self.identity("2.0.3", "f"), "HOSTED_INSTALLED_ARTIFACT_MISMATCH")):
            with patch.dict(prod, {"installed": installed}):
                self.assertEqual(self.check()["production"]["code"], code)
        obs = prod["observation"]
        with patch.dict(obs, {"web": {**obs["web"], "identity": self.release}}):
            self.assertEqual(self.check()["production"]["state"], "unknown")
        latest = self.identity("2.0.4", "b")
        with patch.dict(obs["web"], {"identity": latest}), patch.dict(obs["worker"], {"identity": latest}):
            self.assertEqual(self.check()["production"]["code"], "HOSTED_NO_DOWNGRADE_OR_REPLACEMENT")
        with patch.dict(self.profile["release"], {"asset": "source.tar.gz"}):
            with self.assertRaisesRegex(drill.RehearsalError, "HOSTED_OFFICIAL_ASSET_IDENTITY_REQUIRED"):
                self.check()

    def test_cli_only_rehearses_synthetic_profile_and_outputs_no_binding_secrets(self):
        with tempfile.TemporaryDirectory() as scratch:
            file = Path(scratch) / "hosted.json"
            file.write_text(json.dumps(self.profile))
            command = [sys.executable, "-B", str(SCRIPT), "--hosted-profile", str(file)]
            first = subprocess.run(command, capture_output=True, timeout=10, check=True)
            self.assertEqual(json.loads(first.stdout), self.check())
            self.assertNotIn(self.profile["production"]["binding"]["database"].encode(), first.stdout)
            self.assertNotIn(str(file).encode(), first.stdout)
            file.write_text(json.dumps({**self.profile, "evidence": "operator-capture"}))
            denied = subprocess.run(command, capture_output=True, timeout=10)
            self.assertEqual((denied.returncode, denied.stdout), (1, b""))
            self.assertEqual(denied.stderr.strip(), b"HOSTED_REHEARSAL_REQUIRES_SYNTHETIC_PROFILE")
            file.write_text('{"schema":"any","schema":"duplicate"}')
            duplicate = subprocess.run(command, capture_output=True, timeout=10)
            self.assertEqual((duplicate.returncode, duplicate.stdout), (1, b""))
            self.assertEqual(duplicate.stderr.strip(), b"HOSTED_REHEARSAL_DUPLICATE_FIELD")
            file.write_bytes(b"x"*65537)
            large = subprocess.run(command, capture_output=True, timeout=10)
            self.assertEqual((large.returncode, large.stdout), (1, b""))
            self.assertEqual(large.stderr.strip(), b"HOSTED_REHEARSAL_PROFILE_TOO_LARGE")

    def test_same_cli_reobserves_isolated_synthetic_supervisor_without_duplicate_activation(self):
        old = self.identity("2.0.2", "b")
        self.profile["stage"] = self.environment(old, "1")
        self.profile["stage"]["observation"]["legacyServices"] = 1
        self.profile["stage"]["installed"] = self.profile["production"]["installed"] = None
        self.profile["acceptance"] = None
        # Test-only executable: this does not import shell/service code, use any
        # environment secrets, connect, or open a path outside its own fixture.
        supervisor = """
import json, pathlib, sys
path = pathlib.Path("hosted.json")
before = json.loads(path.read_text())
assert before["evidence"] == "synthetic"
env, operation = sys.argv[1:]
host = before[env]
obs = host["observation"]
identity = before["release"]["identity"]
if operation == "install":
    assert host["installed"] is None
    host["installed"] = identity
elif operation == "disable-legacy":
    assert host["installed"] == identity and obs["queue"] == "clear"
    assert obs["legacyServices"] == 1
    obs.update(legacyServices=0, web=None, worker=None, schedulers=0)
elif operation == "activate":
    assert host["journal"] == "none" and host["installed"] == identity and not obs["legacyServices"]
    host["journal"] = "unresolved"
    obs.update(web=dict(role="web", mode="live", identity=identity), worker=None, schedulers=0, activation=None)
elif operation == "observe":
    assert host["journal"] == "unresolved" and obs["web"]["identity"] == identity
    obs.update(worker=dict(role="scheduled-worker", mode="live", identity=identity),
               schedulers=1, activation=("1" if env == "stage" else "2")*64)
elif operation == "accept-synthetic":
    assert env == "stage" and obs["schedulers"] == 1
    before["acceptance"] = dict(environment=env, identity=identity, **host["binding"],
        activation=obs["activation"], login="authenticated-account", model="native-original",
        tool="observed-return", data="observed-return", schedule="completed-without-mail", testEmails=0)
else:
    raise AssertionError("unsupported scratch operation")
temp = path.with_suffix(".next")
temp.write_text(json.dumps(before))
temp.replace(path)
with pathlib.Path("actions.txt").open("a") as log:
    print(env, operation, file=log)
"""
        with tempfile.TemporaryDirectory() as scratch:
            file = Path(scratch) / "hosted.json"
            file.write_text(json.dumps(self.profile))

            def observation():
                args = [sys.executable, "-B", str(SCRIPT), "--hosted-profile", str(file)]
                return json.loads(subprocess.check_output(args, cwd=scratch, timeout=10))

            def perform(env, expected, operation):
                inspected = observation()
                self.assertIs(inspected["willMutate"], False)
                self.assertEqual(inspected[env]["code"], expected)
                subprocess.run([sys.executable, "-B", "-c", supervisor, env, operation],
                               check=True, timeout=10, cwd=scratch)

            perform("stage", "HOSTED_INSTALL_REQUIRED", "install")
            perform("stage", "HOSTED_LEGACY_ACTIVE", "disable-legacy")
            for env in ("stage", "production"):
                if env == "production":
                    perform(env, "HOSTED_INSTALL_REQUIRED", "install")
                perform(env, "HOSTED_ACTIVATION_READY", "activate")
                first = observation()
                self.assertEqual(first[env]["state"], "unknown")
                self.assertEqual(first, observation())
                perform(env, "HOSTED_ACTIVATION_UNCERTAIN", "observe")
                if env == "stage":
                    self.assertEqual(observation()["production"]["code"], "HOSTED_STAGE_NOT_ACCEPTED")
                    perform(env, "HOSTED_STAGE_ACCEPTANCE_REQUIRED", "accept-synthetic")
            end = observation()
            self.assertEqual(end, observation())
            self.assertEqual((end["stage"]["state"], end["production"]["state"]), ("applied", "applied"))
            journal = (Path(scratch)/"actions.txt").read_text().splitlines()
            self.assertEqual(journal, ["stage install", "stage disable-legacy", "stage activate",
                                       "stage observe", "stage accept-synthetic", "production install",
                                       "production activate", "production observe"])
