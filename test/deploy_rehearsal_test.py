import hashlib
import importlib.util
import io
import json
import os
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
READBACK = SCRIPT.with_name("read-hosted-systemd.py")
spec_systemd = importlib.util.spec_from_file_location("hosted_systemd_readback", READBACK)
readback = importlib.util.module_from_spec(spec_systemd)
spec_systemd.loader.exec_module(readback)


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
                            stage=stage, production=prod, acceptance=self.proof(stage),
                            configuration=self.configuration(stage, prod))

    def configuration(self, stage, production):
        policy, inventory = {}, {}
        for name, env in (("stage", stage), ("production", production)):
            policy[name] = dict(features=dict(web=[], worker=[]), businessParityRequired=False,
                                kvSelectionRevision="synthetic-kv-metadata-rev-1")
            roles = {role: dict(binding="verified", nativeModelRoute="verified-native",
                                slots={"native-model": "verified-present"})
                     for role in ("web", "worker")}
            inventory[name] = dict(source="trusted-local-inventory", environment=name,
                                   identity=dict(self.release), binding=dict(env["binding"]),
                                   ownerProject="verified", roles=roles, parity="unknown",
                                   selection=json.loads(json.dumps(policy[name])))
        return dict(policy=policy, inventory=inventory)

    def refresh_config_selection(self, name):
        cfg = self.profile["configuration"]
        cfg["inventory"][name]["selection"] = json.loads(json.dumps(cfg["policy"][name]))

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
        self.profile["configuration"] = self.configuration(self.profile["stage"], self.profile["production"])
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

    def test_configuration_preflight_blocks_before_stopping_even_when_stage_is_accepted(self):
        prod = self.profile["production"]
        prod["observation"]["legacyServices"] = 1
        cfg = self.profile["configuration"]
        inv = cfg["inventory"]["production"]
        slots = inv["roles"]["web"]["slots"]
        for status, code in (
                ("missing", "HOSTED_REQUIRED_SLOT_MISSING"),
                ("empty", "HOSTED_REQUIRED_SLOT_EMPTY"),
                ("wrong-environment", "HOSTED_REQUIRED_SLOT_WRONG_ENVIRONMENT"),
                ("permission-unverified", "HOSTED_REQUIRED_SLOT_PERMISSION_UNVERIFIED")):
            with self.subTest(status=status), patch.dict(slots, {"native-model": status}):
                result = self.check()["production"]
                self.assertEqual((result["state"], result["code"]), ("blocked", code))
                self.assertEqual((result["component"], result["slot"]), ("web", "native-model"))
                self.assertNotIn("STOP_LEGACY", result["next"])
        with patch.dict(cfg["inventory"], {"production": None}):
            self.assertEqual(self.check()["production"]["code"], "HOSTED_CONFIG_INVENTORY_UNAVAILABLE")
        with patch.dict(inv, {"environment": "stage"}):
            self.assertEqual(self.check()["production"]["code"], "HOSTED_CONFIG_WRONG_ENVIRONMENT")
        with patch.dict(inv, {"binding": self.profile["stage"]["binding"]}):
            self.assertEqual(self.check()["production"]["code"], "HOSTED_CONFIG_INVENTORY_UNBOUND")
        with patch.dict(inv, {"ownerProject": "unverified"}):
            self.assertEqual(self.check()["production"]["code"], "HOSTED_OWNER_PROJECT_UNVERIFIED")
        with patch.dict(inv["roles"]["worker"], {"binding": "unverified"}):
            self.assertEqual(self.check()["production"]["code"], "HOSTED_ROLE_BINDING_UNVERIFIED")
        with patch.dict(inv["roles"]["worker"], {"nativeModelRoute": "wrong-environment"}):
            self.assertEqual(self.check()["production"]["code"], "HOSTED_NATIVE_MODEL_ROUTE_WRONG_ENVIRONMENT")
        with patch.dict(inv["roles"]["web"], {"nativeModelRoute": "offline"}):
            self.assertEqual(self.check()["production"]["code"], "HOSTED_NATIVE_MODEL_ROUTE_UNVERIFIED")
        self.assertEqual(self.check()["production"]["code"], "HOSTED_LEGACY_ACTIVE")

    def test_only_selected_optional_provider_slots_are_required_per_role(self):
        cfg = self.profile["configuration"]
        features = cfg["policy"]["production"]["features"]
        roles = cfg["inventory"]["production"]["roles"]
        self.assertEqual(self.check()["production"]["code"], "HOSTED_ACTIVATION_READY")
        features.update(web=["wind", "paid-search"], worker=["mail"])
        self.assertEqual(self.check()["production"]["code"], "HOSTED_CONFIG_SELECTION_STALE")
        self.refresh_config_selection("production")
        for role, feature in (("web", "wind"), ("web", "paid-search"), ("worker", "mail")):
            denied = self.check()["production"]
            self.assertEqual((denied["component"], denied["slot"]), (role, feature))
            self.assertEqual(denied["code"], "HOSTED_REQUIRED_SLOT_PERMISSION_UNVERIFIED")
            roles[role]["slots"][feature] = "verified-present"
        self.assertEqual(self.check()["production"]["code"], "HOSTED_ACTIVATION_READY")
        roles["web"]["slots"]["mail"] = "empty"
        self.assertEqual(self.check()["production"]["code"], "HOSTED_ACTIVATION_READY")
        self.profile["acceptance"] = None
        self.assertEqual(self.check()["stage"]["code"], "HOSTED_STAGE_ACCEPTANCE_REQUIRED")

    def test_approved_business_parity_status_without_names_hashes_or_values(self):
        cfg = self.profile["configuration"]
        prod = cfg["inventory"]["production"]
        cfg["policy"]["production"]["businessParityRequired"] = True
        self.refresh_config_selection("production")
        for state, code in (("unknown", "HOSTED_BUSINESS_PARITY_UNKNOWN"),
                            ("mismatch", "HOSTED_BUSINESS_PARITY_MISMATCH")):
            with patch.dict(prod, {"parity": state}):
                result = self.check()["production"]
                self.assertEqual((result["code"], result["parity"]), (code, state))
                self.assertNotIn("slots", result)
        prod["parity"] = "match"
        self.assertEqual(self.check()["production"]["code"], "HOSTED_ACTIVATION_READY")
        self.assertEqual(self.check()["production"]["parity"], "match")
        with patch.dict(prod["roles"]["web"]["slots"], {"PRIVATE_NAME_DO_NOT_ECHO": "VERBATIM_SECRET"}):
            result = self.check()["production"]
            self.assertEqual(result["code"], "HOSTED_CONFIG_SLOT_STATUS_INVALID")
            text = json.dumps(result)
            self.assertNotIn("PRIVATE_NAME_DO_NOT_ECHO", text)
            self.assertNotIn("VERBATIM_SECRET", text)

    def test_stage_inventory_is_required_before_install_and_policy_cannot_select_unknown_slot(self):
        cfg = self.profile["configuration"]
        stage = self.profile["stage"]
        stage["installed"] = None
        stage["observation"].update(web=None, worker=None, schedulers=0)
        with patch.dict(cfg["inventory"], {"stage": None}):
            self.assertEqual(self.check()["stage"]["code"], "HOSTED_CONFIG_INVENTORY_UNAVAILABLE")
            self.assertFalse(self.check()["stageAccepted"])
        self.assertEqual(self.check()["stage"]["code"], "HOSTED_INSTALL_REQUIRED")
        cfg["policy"]["stage"]["features"]["worker"] = ["PRIVATE_ALIAS"]
        with self.assertRaisesRegex(drill.RehearsalError, "HOSTED_CONFIG_PREFLIGHT_POLICY_REQUIRED"):
            self.check()

    def test_both_environments_report_all_mixed_blocks_before_stage_acceptance(self):
        self.profile["acceptance"] = None
        self.profile["production"]["observation"]["legacyServices"] = 1
        cfg = self.profile["configuration"]
        inv = cfg["inventory"]["production"]
        cfg["policy"]["production"].update(features={"web": [], "worker": ["mail"]},
                                          businessParityRequired=True)
        self.refresh_config_selection("production")
        class Unselected:
            def __eq__(self, _other):
                raise AssertionError("an unselected Wind row must not be inspected")
        inv["roles"]["web"]["slots"].update({"native-model": "missing", "wind": Unselected()})
        inv["roles"]["worker"]["slots"]["mail"] = "empty"
        cfg["inventory"]["stage"]["roles"]["worker"]["slots"]["native-model"] = "permission-unverified"
        output = self.check()
        diag = output["configurationDiagnostics"]
        self.assertEqual([(row["code"], row.get("component"), row.get("slot"), row.get("parity"))
                          for row in diag["production"]], [
            ("HOSTED_REQUIRED_SLOT_MISSING", "web", "native-model", None),
            ("HOSTED_REQUIRED_SLOT_EMPTY", "worker", "mail", None),
            ("HOSTED_BUSINESS_PARITY_UNKNOWN", None, None, "unknown"),
        ])
        self.assertEqual([row["code"] for row in diag["stage"]], ["HOSTED_REQUIRED_SLOT_PERMISSION_UNVERIFIED"])
        self.assertFalse(output["stageAccepted"])
        self.assertFalse(output["willMutate"])
        self.assertEqual(output["production"]["state"], "blocked")
        self.assertEqual(output["production"]["code"], "HOSTED_REQUIRED_SLOT_MISSING")
        self.assertNotIn("wind", json.dumps(output))
        self.assertNotIn("STOP_LEGACY", json.dumps(output))
        self.assertNotIn("ACTIVATION_READY", json.dumps(output))
        self.assertEqual(output, self.check())

    def test_untrusted_or_stale_inventory_never_consults_role_or_slot_details(self):
        cfg = self.profile["configuration"]
        inv = cfg["inventory"]["production"]
        class Hidden:
            def __eq__(self, _other):
                raise AssertionError("unbound rows must not be compared")
        with patch.dict(inv, {"source": "untrusted", "environment": Hidden(), "parity": Hidden(),
                             "roles": Hidden(), "ownerProject": Hidden()}):
            result = self.check()["configurationDiagnostics"]["production"]
            self.assertEqual([row["code"] for row in result], ["HOSTED_CONFIG_INVENTORY_UNBOUND"])
        cfg["policy"]["production"]["kvSelectionRevision"] = "synthetic-kv-metadata-rev-2"
        with patch.dict(inv, {"ownerProject": Hidden(), "roles": {"web": Hidden(), "worker": Hidden()}}):
            result = self.check()["configurationDiagnostics"]["production"]
            self.assertEqual([row["code"] for row in result], ["HOSTED_CONFIG_SELECTION_STALE"])
            self.assertNotIn("synthetic-kv-metadata-rev", json.dumps(result))
        self.refresh_config_selection("production")
        self.assertEqual(self.check()["configurationDiagnostics"]["production"], [])
        self.profile["production"]["binding"]["configuration"] = "9"*64
        self.assertEqual([row["code"] for row in self.check()["configurationDiagnostics"]["production"]],
                         ["HOSTED_CONFIG_INVENTORY_UNBOUND"])

    def test_configuration_diagnostics_are_bounded_and_order_independent(self):
        cfg = self.profile["configuration"]
        env = cfg["policy"]["production"]
        env.update(features={role: list(reversed(drill.OPTIONAL_SLOTS)) for role in drill.HOSTED_ROLES},
                   businessParityRequired=True)
        self.refresh_config_selection("production")
        inv = cfg["inventory"]["production"]
        inv["ownerProject"] = "unverified"
        for row in inv["roles"].values():
            row.update(nativeModelRoute="unverified", slots={})
        expected_slots = [(role, slot) for role in drill.HOSTED_ROLES
                          for slot in ("native-model", *drill.OPTIONAL_SLOTS)]
        before = self.check()["configurationDiagnostics"]["production"]
        self.assertEqual(len(before), 12)
        self.assertEqual([(row["component"], row["slot"]) for row in before if "slot" in row], expected_slots)
        env["features"] = {role: list(drill.OPTIONAL_SLOTS) for role in reversed(drill.HOSTED_ROLES)}
        self.assertEqual(self.check()["configurationDiagnostics"]["production"], before)

    def test_business_compare_reads_only_approved_alias_and_compares_key_and_value_in_memory(self):
        row = dict(kind="approved-business-kv", verified=True, name=b"PRIVATE_NAME", value=b"PRIVATE_VALUE")
        def comparison(stage, prod):
            seen = []
            def read(env, value, alias):
                seen.append((env, alias))
                if isinstance(value, Exception):
                    raise value
                return value
            state = drill.compare_approved_business_entries(["approved-one"],
                lambda alias: read("stage", stage, alias), lambda alias: read("production", prod, alias))
            self.assertTrue(all(alias == "approved-one" for _, alias in seen))
            self.assertIn(state, ("match", "mismatch", "unknown"))
            return state
        self.assertEqual(comparison(row, row), "match")
        self.assertEqual(comparison(row, {**row, "name": b"different"}), "mismatch")
        self.assertEqual(comparison(row, {**row, "value": b"different"}), "mismatch")
        self.assertEqual(comparison(row, {**row, "value": b""}), "unknown")
        self.assertEqual(comparison(row, {**row, "verified": False}), "unknown")
        self.assertEqual(comparison(row, {**row, "kind": "auth-identity"}), "unknown")
        self.assertEqual(comparison(row, PermissionError("NEVER_RENDER")), "unknown")
        def deny(_):
            self.fail("unapproved source must never be read")
        self.assertEqual(drill.compare_approved_business_entries([], deny, deny), "unknown")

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


class HostedSystemdReadbackTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        self.proc = self.root/"proc"
        self.proc.mkdir()
        self.install = self.root/"v12.34.56"
        self.install.mkdir()
        self.node = self.root/"registered-node"
        self.node.write_bytes(b"not executed in this fixture")
        lock = b"{}"
        receipt = ("version=12.34.56\ncommit="+("b"*40)+"\ntree="+("c"*40)
                   +"\nnode=26.15.1\nnpm=11.0.0\nplatform=linux/x64\nlock_sha256="
                   +hashlib.sha256(lock).hexdigest()+"\n").encode()
        for rel, data in {
                "bin/fundlix": b"fixture launcher pinned but never executed",
                "release.receipt": receipt,
                "package-lock.json": lock,
                "install.sha256": b"a"*64+b"  fundlix-linux-x64.tar.gz\n",
                readback.ENTRIES["web"]: b"fixture Web entry",
                readback.ENTRIES["worker"]: b"fixture Worker entry"
        }.items():
            f = self.install/rel
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(data)
        self.registration = self.root/"registration.json"
        self.units = {}
        self.paths = {}
        cfg = dict(schema=readback.REGISTRATION, environment="stage", manager="system",
                   packageRoot=str(self.install), node=str(self.node),
                   identity=dict(schema=readback.INSTALLED_RELEASE, version="12.34.56", commit="b"*40,
                                 tree="c"*40, archiveSha256="a"*64), units={},
                   receiptSha256=readback.digest(self.install/"release.receipt", 4096),
                   launcherSha256=readback.digest(self.install/"bin/fundlix", 16384))
        for role, pid in (("web", 21001), ("worker", 21002)):
            name = "registered-stage-"+role+".service"
            group = "/system.slice/"+name
            cfg["units"][role] = dict(name=name, uid=3001, entrySha256=readback.digest(
                self.install/readback.ENTRIES[role], 2*1024**2))
            self.units[name] = dict(Id=name, LoadState="loaded", ActiveState="active", SubState="running",
                                    MainPID=str(pid), ControlGroup=group, UnitFileState="enabled")
            p = self.proc/str(pid)
            p.mkdir()
            self.paths[role] = p
            # Fields following (comm) are state, ppid, ..., starttime.
            (p/"stat").write_bytes(str(pid).encode()+b" (name with ) marker) S "+b"0 "*18+b"987\n")
            (p/"cgroup").write_text("0::"+group+"\n")
            (p/"status").write_text("Name:\tprivate worker-ish\nUid:\t3001\t3001\t3001\t3001\n")
            (p/"cwd").symlink_to(self.install, target_is_directory=True)
            (p/"exe").symlink_to(self.node)
            args = (["serve", "--config", "/PRIVATE_FIXTURE_CONFIG"] if role == "web" else
                    ["--project", "/PRIVATE_FIXTURE_PROJECT", "--live-config", "/PRIVATE_FIXTURE_CONFIG",
                     "--role", "scheduled-worker", "--existing-project-id", "PRIVATE_FIXTURE_OWNER"])
            (p/"cmdline").write_bytes(b"\0".join(os.fsencode(t) for t in (
                str(self.node), readback.ENTRIES[role], *args))+b"\0")
        self.raw = cfg
        self.registration.write_text(json.dumps(cfg))
        self.registration.chmod(0o600)
        self.cfg = readback.read_registration(self.registration)

    def query(self, manager, unit):
        self.assertEqual(manager, "system")
        return dict(self.units[unit])

    def snapshot(self):
        return readback.snapshot(self.cfg, self.query, self.proc)

    def test_active_roles_read_same_registered_package_but_never_infer_lease(self):
        result = self.snapshot()
        self.assertEqual(result["state"], "observed")
        self.assertIs(result["readOnly"], True)
        self.assertEqual(result["schedulerLease"], "unknown")
        for role in ("web", "worker"):
            self.assertEqual(result[role], dict(state="running", enabled=True,
                identity={"version": "12.34.56", "archiveSha256": "a"*64}, code="RUNNING_REGISTERED_PACKAGE"))
        redacted = json.dumps(result)
        for secret in (str(self.root), "PRIVATE_FIXTURE_", "21001", "21002", "registered-stage-web"):
            self.assertNotIn(secret, redacted)

    def test_stopped_and_transitional_are_not_green_or_conflated(self):
        name = self.cfg["units"]["worker"]["name"]
        worker = self.units[name]
        worker.update(MainPID="0", ControlGroup="", ActiveState="inactive", SubState="dead", UnitFileState="disabled")
        self.assertEqual(self.snapshot()["worker"], dict(state="stopped", enabled=False,
            identity=None, code="UNIT_NOT_RUNNING"))
        worker.update(ActiveState="activating", SubState="start")
        result = self.snapshot()
        self.assertEqual(result["state"], "partial")
        self.assertEqual(result["worker"]["code"], "SYSTEMD_UNIT_TRANSITIONAL")
        self.assertIsNone(result["worker"]["identity"])

    def test_cgroup_uid_entry_and_receipt_are_required_not_optional_hints(self):
        p = self.paths["worker"]
        for file, wrong, code in (
                ("cgroup", b"0::/system.slice/foreign.service\n", "PROCESS_CGROUP_OR_UID_MISMATCH"),
                ("status", b"Uid:\t3001\t3001\t3002\t3001\n", "PROCESS_CGROUP_OR_UID_MISMATCH"),
                ("cmdline", b"node\0dist/src/gui-cli.mjs\0--role\0combined\0", "PROCESS_ROLE_ENTRY_MISMATCH"),
        ):
            with self.subTest(file=file):
                target = p/file
                old = target.read_bytes()
                target.write_bytes(wrong)
                self.assertEqual(self.snapshot()["worker"]["code"], code)
                target.write_bytes(old)
        (self.install/"install.sha256").write_bytes(b"b"*64+b"  fundlix-linux-x64.tar.gz\n")
        self.assertEqual(self.snapshot()["web"]["code"], "REGISTERED_RELEASE_BYTES_MISMATCH")
        self.assertIsNone(self.snapshot()["web"]["identity"])
        (self.install/"install.sha256").write_bytes(b"a"*64+b"  fundlix-linux-x64.tar.gz\n")
        with patch.dict(self.cfg["identity"], {"tree": "d"*40}):
            self.assertEqual(self.snapshot()["web"]["code"], "REGISTERED_RELEASE_BYTES_MISMATCH")
        (self.install/"package-lock.json").write_bytes(b"corrupted")
        self.assertEqual(self.snapshot()["worker"]["code"], "REGISTERED_RELEASE_BYTES_MISMATCH")

    def test_deceptive_cwd_and_main_pid_reuse_cannot_get_a_version(self):
        p = self.paths["worker"]
        (p/"cwd").unlink()
        (p/"cwd").symlink_to(self.root)
        self.assertEqual(self.snapshot()["worker"]["code"], "PROCESS_PACKAGE_ROOT_MISMATCH")
        (p/"cwd").unlink()
        (p/"cwd").symlink_to(self.install)
        stat_path = p/"stat"
        prior = stat_path.read_bytes()
        count = [0]

        def process_reused(manager, name):
            count[0] += 1
            if count[0] == 2:
                stat_path.write_bytes(prior.replace(b"987", b"988"))
            return self.query(manager, name)

        result = readback.role_snapshot(self.cfg, "worker", process_reused, self.proc)
        self.assertEqual(result["code"], "PROCESS_OR_UNIT_CHANGED")
        self.assertIsNone(result["identity"])

    def test_only_query_whitelisted_systemd_properties_and_ignore_stderr(self):
        name = self.cfg["units"]["web"]["name"]
        wire = ("\n".join(f"{k}={v}" for k, v in self.units[name].items())+"\n").encode()
        with patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 0, stdout=wire)) as call:
            self.assertEqual(readback.read_unit("system", name, call), self.units[name])
            self.assertEqual(call.call_args.args[0],
                ["/usr/bin/systemctl", "--no-pager", "--no-ask-password", "show", "--all",
                 "--property="+",".join(readback.PROPERTIES), "--", name])
            self.assertEqual(call.call_args.kwargs["stderr"], subprocess.DEVNULL)
            self.assertEqual(call.call_args.kwargs["env"], {"PATH": "/usr/bin:/bin", "LC_ALL": "C"})
        with patch.object(subprocess, "run", side_effect=subprocess.TimeoutExpired("private", 3)) as call:
            with self.assertRaisesRegex(readback.Block, "^SYSTEMD_READBACK_TIMED_OUT$"):
                readback.read_unit("system", name, call)
        with self.assertRaisesRegex(readback.Block, "REGISTERED_UNIT_INVALID"):
            readback.read_unit("system", "--force", call)

    def test_registration_link_permissions_invalid_unit_and_cli_failure_are_bounded(self):
        self.registration.chmod(0o644)
        p = subprocess.run([sys.executable, "-B", str(READBACK), str(self.registration)],
                           capture_output=True, timeout=5)
        self.assertEqual(p.returncode, 2)
        self.assertEqual(json.loads(p.stdout)["code"], "REGISTRATION_PERMISSIONS_UNSAFE")
        self.assertNotIn(str(self.root).encode(), p.stdout+p.stderr)
        self.registration.chmod(0o600)
        alias = self.root/"alias"
        alias.symlink_to(self.registration)
        with self.assertRaisesRegex(readback.Block, "REGISTERED_PATH_INVALID"):
            readback.read_registration(alias)
        self.raw["units"]["worker"]["name"] = self.raw["units"]["web"]["name"]
        self.registration.write_text(json.dumps(self.raw))
        with self.assertRaisesRegex(readback.Block, "REGISTERED_UNITS_NOT_DISTINCT"):
            readback.read_registration(self.registration)

    @unittest.skipUnless(sys.platform == "linux" and Path("/proc/self/stat").is_file(), "Linux procfs required")
    def test_linux_proc_stat_for_real_isolated_non_deployment_subprocess(self):
        with subprocess.Popen([sys.executable, "-B", "-c", "import time; time.sleep(10)"],
                              stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL) as child:
            try:
                proc = Path("/proc")/str(child.pid)
                self.assertEqual(readback.start_ticks(proc, child.pid), readback.start_ticks(proc, child.pid))
            finally:
                child.terminate()
                child.wait(timeout=3)
