import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
import stage_handoff as subject

SOURCE = Path(__file__).resolve().parent
DOCTOR = (SOURCE / "release_doctor.py") if (SOURCE / "release_doctor.py").is_file() else SOURCE.parent / (
    "fundlix-release-plugin-work/open-etf-agent-maintainer/skills/"
    "fundlix-release-doctor/scripts/release_doctor.py"
)
PROJECT = "10000000-2000-3000-4000-500000000000"
CANDIDATE = "a" * 40
TREE = "b" * 40
EVAL = "c" * 40
TARGET = "synthetic-preview"


def js(value):
    return json.dumps(value, separators=(",", ":")).encode()


def sha(value):
    return hashlib.sha256(value).hexdigest()


class StageHandoff(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix=".handoff-fixture-", dir=SOURCE)
        self.addCleanup(temp.cleanup)
        self.scratch = Path(temp.name)
        self.control = self.scratch / "control"
        self.control.mkdir(mode=0o700)
        self.root = self.scratch / "evidence"
        self.root.mkdir(mode=0o700)
        (self.root / "questions").mkdir()
        self.bundle_path = self.scratch / "bundle.json"
        self.key = Ed25519PrivateKey.generate()
        self.pub = self.key.public_key().public_bytes_raw()
        self.policy = {
            "schema": "fundlix.stage-handoff-policy/v1", "projectId": PROJECT,
            "targetId": TARGET, "evidenceMode": "signed", "observationKeySha256": sha(self.pub),
        }
        self.write_policy()
        self.fixture_bundle()

    def write_policy(self):
        path = self.control / subject.POLICY_FILE
        path.write_bytes(js(self.policy))
        path.chmod(0o600)

    def fixture_bundle(self, candidate=CANDIDATE, max_per_case=1, max_per_version=200, question_count=None, rate=9000, groups=None):
        cases, tasks, manifest, book, strata = [], [], [], [], []
        counts=groups or {None:(3,3,4),10:(3,3,4),20:(5,5,10),30:(6,6,18)}[question_count]
        for group, count in zip(("fixed", "seeded", "change"), counts, strict=True):
            ids = []
            for i in range(count):
                cid = f"{group}-{i}"
                ids.append(cid)
                question = f"PUBLIC_SYNTHETIC_PROMPT {cid}"
                q = f"questions/{cid}.txt"
                (self.root / q).write_bytes(question.encode())
                version, rubric, prompt_hash = "1", "2", sha(question.encode())
                frozen = dict(caseId=cid, caseVersion=version, rubricVersion=rubric,
                              promptSha256=prompt_hash)
                cases.append(dict(frozen, group=group, **(
                    {"change": {"commit": candidate, "assertion": "Synthetic specification"}}
                    if group == "change" else {}
                )))
                run = f"fixture-{candidate[0]}-{cid}"
                tasks.append(dict(caseId=cid, runId=run, questionFile=q,
                                  reportFile=f"reports/{cid}.report.json",
                                  promptSha256=prompt_hash, action="submit"))
                manifest.append(dict(frozen, runId=run, report=None))
                book.append(dict(id=cid, version=version, rubric={"version": rubric},
                                 prompt=question))
            strata.append(dict(id="changes" if group == "change" else group, count=count,
                               candidates=ids, selected=ids))

        plan = {
            "schema": "fundlix-release-preflight-plan@2", "version": "2.0.0",
            "candidateSha": candidate, "candidateTree": TREE, "eval": {"sourceCommit": EVAL},
            "cases": cases, "selection": {"seed": "frozen-fixture", "strata": strata},
            "profile": {"model": "gpt-6.3-astra", "maxRequestsPerCase": max_per_case,
                        "maxRequestsPerVersion": max_per_version},
        }
        if question_count is not None:
            plan.update(schema="fundlix-release-preflight-plan@3",questionCount=question_count,
                        minPassRateBps=rate,minQualified=(question_count*rate+9999)//10000,
                        caseGroups=dict(zip(("fixed","seeded","change"),counts,strict=True)))
        tar = b"SYNTHETIC PACKAGE. NEVER EXECUTE."
        zbytes = io.BytesIO()
        with ZipFile(zbytes, "w") as archive:
            archive.writestr("fundlix-linux-x64.tar.gz", tar)
            archive.writestr("SHA256SUMS", f"{sha(tar)}  fundlix-linux-x64.tar.gz\n")
        projected = js(dict(schema="fundlix-eval-cases@1", cases=book))
        files = {
            "zip": ("actions.zip", zbytes.getvalue()),
            "tar": ("fundlix-linux-x64.tar.gz", tar),
            "plan": ("plan.json", js(plan)),
            "casebook": ("release-casebook.json", projected),
            "tasks": ("tasks.json", js(dict(casebookSha256=sha(projected), tasks=tasks))),
            "manifest": ("manifest.json", js(dict(schema="fundlix-cli-report-manifest@1",
                                                 sourceType="operator-capture", cases=manifest))),
        }
        self.bundle = {
            "schema": "fundlix-release-doctor.input/v1",
            "candidate": dict(repo="hpoenixf/fundlix", branch="release/2.0.0",
                              version="2.0.0", sha=candidate, tree=TREE, evalSha=EVAL),
            "ci": {
                n: dict(headSha=candidate, conclusion="success", runId=i)
                for i, n in enumerate(("Verify", "Compose", "Quickstart"), 1)
            },
            "artifact": dict(id=42, runId=3, headSha=candidate,
                             zipSha256=sha(zbytes.getvalue()), tarSha256=sha(tar)),
            "coldInstall": dict(headSha=candidate, passed=True, tarSha256=sha(tar)),
            "files": {},
        }
        for key, (name, data) in files.items():
            (self.root / name).write_bytes(data)
            self.bundle["files"][key] = {"path": name, "sha256": sha(data)}
        binding = subject.trusted_doctor(DOCTOR)["check"](self.bundle, self.root)["binding"]
        now = datetime.now(timezone.utc)
        stamp = lambda d: d.strftime("%Y-%m-%dT%H:%M:%SZ")
        self.payload = {
            "schema": "fundlix.stage-observation/v1", "binding": binding,
            "scope": "observe-frozen-batch", "stageOnly": True, "isolated": True,
            "productionAccess": False, "mailEnabled": False, "schedulerEnabled": False,
            "singleExecutor": True, "providerProfile": "gpt-6.3-astra",
            "issuedAt": stamp(now - timedelta(minutes=1)),
            "expiresAt": stamp(now + timedelta(minutes=5)),
            "projectId": PROJECT, "stageTargetId": TARGET, "projectPersistence": "postgres@1",
            "runs": [dict(runId=x["runId"], caseId=x["caseId"], state="not_sent") for x in tasks],
        }
        self.args = dict(candidate=candidate, inner_sha256=sha(tar),
                         plan_sha256=sha(js(plan)), project=PROJECT, control_dir=self.control,
                         evidence_dir=self.root, bundle=self.bundle_path, doctor=DOCTOR)
        self.sign()

    def test_tier_is_bound_at_doctor_and_claim(self):
        for n in (10, 20, 30):
            with self.subTest(question_count=n):
                self.fixture_bundle(question_count=n)
                doctor = subject.trusted_doctor(DOCTOR)
                report = doctor["check"](self.bundle, self.root, self.policy["observationKeySha256"])
                self.assertEqual((report["binding"]["questionCount"],report["denominator"]), (n,n))
                self.assertEqual(self.cmd()["state"],"HANDOFF_RECORDED")
                claim=self.control/"v2.0.0.claim.json"
                data=json.loads(claim.read_bytes())
                self.assertEqual((data["questionCount"],data["minPassRateBps"],data["minQualified"]), (n,9000,n*9//10))
                claim.unlink()  # independent synthetic scenario

    def test_explicit_count_tampering_rejected_before_claim(self):
        self.fixture_bundle(question_count=20)
        path=self.root/"plan.json"; correct=json.loads(path.read_bytes())
        def reject(mutations,code):
            altered={**correct,**mutations}; raw=js(altered); path.write_bytes(raw)
            self.bundle["files"]["plan"]["sha256"]=sha(raw); self.bundle.pop("stage",None)
            self.write_bundle()
            self.assertEqual(self.cmd()["blocker"],code)
            self.assertFalse((self.control/"v2.0.0.claim.json").exists())
        for invalid in (True,20.0,None,"20",12):
            reject({"questionCount":invalid},"INVALID_FROZEN_QUESTION_COUNT")
        reject({"schema":"fundlix-release-preflight-plan@2"},"LEGACY_PLAN_COUNT_OVERRIDE")
        for rate in (8999,10001,9000.0,True):
            reject({"minPassRateBps":rate},"INVALID_FROZEN_QUALIFICATION")
        for minimum in (17,19,18.0,True,None):
            reject({"minQualified":minimum},"INVALID_FROZEN_QUALIFICATION")
        # Same total but different from the actual 5/5/10 case and strata inventories.
        reject({"caseGroups":{"fixed":6,"seeded":4,"change":10}},"TIER_COMPOSITION_MISMATCH")
        for groups in ({"fixed":4,"seeded":5,"change":10}, {"fixed":0,"seeded":5,"change":15},
                       {"fixed":-1,"seeded":5,"change":16}, {"fixed":True,"seeded":5,"change":14},
                       {"fixed":"5","seeded":5,"change":10}, {"fixed":5,"seeded":15},
                       {"fixed":5,"seeded":5,"change":10,"extra":0}):
            reject({"caseGroups":groups},"TIER_COMPOSITION_MISMATCH")
        reject({"caseGroups":{"fixed":5.0,"seeded":5,"change":10}},"TIER_COMPOSITION_MISMATCH")
        reject({"questionCount":10,"minQualified":9,"caseGroups":{"fixed":3,"seeded":3,"change":4}},"FROZEN_BATCH_SIZE_MISMATCH")
        reject({"cases":correct["cases"][:-1]},"FROZEN_BATCH_SIZE_MISMATCH")
        bad=[dict(x) for x in correct["cases"]];bad[-1]["group"]="fixed"
        reject({"cases":bad},"TIER_COMPOSITION_MISMATCH")
        reject({"profile":{**correct["profile"],"maxRequestsPerVersion":201}},"STAGE_BUDGET_NOT_BOUND")

    def test_authenticated_plan_can_choose_a_nondefault_group_mix(self):
        self.fixture_bundle(question_count=20, groups=(4,5,11))
        path=self.root/"plan.json"; plan=json.loads(path.read_bytes())
        self.assertEqual(self.cmd(claim=False)["state"],"READY_FOR_HANDOFF")
        plan["caseGroups"]={"fixed":5,"seeded":5,"change":10}
        path.write_bytes(js(plan))
        self.assertEqual(self.cmd(claim=False)["blocker"],"PLAN_DIGEST_MISMATCH")
        self.assertFalse((self.control/"v2.0.0.claim.json").exists())

    def test_legacy_mix_stays_exact_without_modern_fields(self):
        self.fixture_bundle(question_count=10,groups=(2,3,5))
        path=self.root/"plan.json"; plan=json.loads(path.read_bytes())
        for key in ("questionCount","minPassRateBps","minQualified","caseGroups"): del plan[key]
        plan["schema"]="fundlix-release-preflight-plan@2";raw=js(plan);path.write_bytes(raw)
        self.bundle["files"]["plan"]["sha256"]=sha(raw)
        self.bundle.pop("stage");self.write_bundle()
        self.assertEqual(self.cmd(claim=False)["blocker"],"NOT_3_3_4")

    def test_stricter_rate_uses_integer_ceiling_and_survives_claim(self):
        self.fixture_bundle(question_count=20,rate=9501)
        self.assertEqual(self.cmd()["state"],"HANDOFF_RECORDED")
        claim=json.loads((self.control/"v2.0.0.claim.json").read_bytes())
        self.assertEqual((claim["minPassRateBps"],claim["minQualified"]),(9501,20))
        binding=self.payload["binding"]
        self.assertFalse(subject.claim_size_matches({**claim,"minPassRateBps":9000,"minQualified":18},binding))
        with self.assertRaises(subject.Block):
            subject.claim_size_matches({**claim,"minPassRateBps":9501.0},binding)

    def write_bundle(self):
        self.bundle_path.write_bytes(js(self.bundle))

    def sign(self, key=None):
        key = self.key if key is None else key
        raw = js(self.payload)
        self.bundle["stage"] = {
            "type": "ed25519", "publicKeyHex": key.public_key().public_bytes_raw().hex(),
            "payloadBase64": base64.b64encode(raw).decode(),
            "signatureBase64": base64.b64encode(key.sign(raw)).decode(),
        }
        self.write_bundle()

    def cmd(self, claim=True, **overrides):
        argv = [sys.executable, "-B", str(SOURCE / "stage_handoff.py")]
        for key, value in dict(self.args, **overrides).items():
            if value is not None:
                argv.extend(["--" + key.replace("_", "-"), str(value)])
        if claim:
            argv.append("--claim")
        result = subprocess.run(argv, capture_output=True, timeout=15,
                                env={"PATH": "/usr/bin:/bin"})
        self.assertEqual(result.stderr, b"")
        self.assertNotIn(b"PUBLIC_SYNTHETIC_PROMPT", result.stdout)
        outcome = json.loads(result.stdout)
        self.assertFalse(outcome["willDispatch"])
        self.assertFalse(outcome["releaseAuthorized"])
        self.assertEqual(result.returncode, 0 if outcome["state"] in {
            "HANDOFF_RECORDED", "READY_FOR_HANDOFF"
        } else 2)
        return outcome

    @property
    def record(self):
        return self.control / "v2.0.0.claim.json"

    def test_check_is_read_only_then_winner_then_no_second_handoff(self):
        self.assertEqual(self.cmd(claim=False)["state"], "READY_FOR_HANDOFF")
        self.assertFalse(self.record.exists())
        self.assertEqual(self.cmd()["state"], "HANDOFF_RECORDED")
        self.assertEqual(json.loads(self.record.read_bytes())["candidate"], CANDIDATE)
        self.assertEqual(self.record.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.cmd()["blocker"], "VERSION_HANDOFF_EXISTS")
        self.assertEqual(self.cmd(claim=False)["state"], "OBSERVE_ONLY")

    def test_concurrent_real_processes_grant_only_one_handoff(self):
        self.enable_local_policy()
        self.write_local_observation()
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(lambda _: self.cmd()["state"], range(8)))
        self.assertEqual(results.count("HANDOFF_RECORDED"), 1)
        self.assertEqual(results.count("OBSERVE_ONLY"), 7)

    def test_never_reclaim_same_version_through_a_different_valid_candidate(self):
        self.assertEqual(self.cmd()["state"], "HANDOFF_RECORDED")
        self.fixture_bundle("d" * 40)
        self.assertEqual(self.cmd()["blocker"], "VERSION_HANDOFF_EXISTS")
        self.assertEqual(json.loads(self.record.read_bytes())["candidate"], CANDIDATE)

    def test_block_missing_stage_or_wrong_signer_or_project(self):
        self.bundle.pop("stage")
        self.write_bundle()
        self.assertEqual(self.cmd()["blocker"], "NO_AUTHENTICATED_STAGE_BINDING")
        self.sign(Ed25519PrivateKey.generate())
        self.assertEqual(self.cmd()["blocker"], "UNKNOWN_STAGE_SIGNER")
        self.payload.pop("projectId")
        self.sign()
        self.assertEqual(self.cmd()["blocker"], "STAGE_PROJECT_PROOF_MISSING_OR_MISMATCH")
        self.assertEqual(self.cmd(project="f" * 8 + PROJECT[8:])["blocker"], "PROJECT_NOT_APPROVED_ON_STAGE")
        self.assertFalse(self.record.exists())

    def test_mismatched_signed_target_requested_inputs_and_changed_archive_block(self):
        self.payload["stageTargetId"] = "different-stage"
        self.sign()
        self.assertEqual(self.cmd()["blocker"], "STAGE_PROJECT_PROOF_MISSING_OR_MISMATCH")
        self.payload["stageTargetId"] = TARGET
        self.sign()
        for name, value in (("candidate", "f" * 40), ("inner_sha256", "f" * 64),
                            ("plan_sha256", "f" * 64)):
            self.assertEqual(self.cmd(**{name: value})["blocker"], "CANDIDATE_HANDOFF_MISMATCH")
        (self.root / "fundlix-linux-x64.tar.gz").write_bytes(b"changed synthetic archive")
        self.assertEqual(self.cmd()["blocker"], "EVIDENCE_DIGEST_MISMATCH")
        self.assertFalse(self.record.exists())

    def test_budget_and_wrong_kind_of_stage_block(self):
        self.fixture_bundle(max_per_case=2)
        self.assertEqual(self.cmd()["blocker"], "STAGE_BUDGET_NOT_BOUND")
        self.fixture_bundle()
        self.payload["productionAccess"] = True
        self.sign()
        self.assertEqual(self.cmd()["blocker"], "STAGE_NOT_ISOLATED")
        self.assertFalse(self.record.exists())

    def test_standalone_defaults_to_200_and_can_check_explicit_historic_budget(self):
        self.assertEqual(subject.DEFAULT_VERSION_BUDGET,json.loads(
            (SOURCE/"config.example.json").read_text())["versionBudget"])
        self.fixture_bundle(max_per_version=100)
        result = self.cmd()
        self.assertEqual(result["blocker"], "STAGE_VERSION_BUDGET_MISMATCH")
        self.assertEqual((result["frozenVersionBudget"], result["registeredVersionBudget"]), (100, 200))
        self.assertFalse(self.record.exists())
        old = subject.handoff(argparse.Namespace(**self.args, authorized_budget=100, claim=False))
        self.assertEqual(old["state"], "READY_FOR_HANDOFF")
        self.assertFalse(self.record.exists())

    def test_unknown_send_and_partial_claim_never_retry(self):
        self.payload["runs"][0]["state"] = "unknown"
        self.sign()
        outcome = self.cmd()
        self.assertEqual((outcome["state"], outcome["blocker"]),
                         ("OBSERVE_ONLY", "UNKNOWN_RUN_DO_NOT_RETRY"))
        self.assertFalse(self.record.exists())
        self.fixture_bundle()
        with patch.object(subject.os, "fsync", side_effect=OSError):
            outcome = subject.handoff(argparse.Namespace(**self.args, claim=True))
        self.assertEqual(outcome["blocker"], "HANDOFF_RECORD_UNCERTAIN")
        self.assertTrue(self.record.exists())
        self.assertEqual(self.cmd()["blocker"], "VERSION_HANDOFF_EXISTS")

    def enable_local_policy(self):
        self.policy.update(evidenceMode="local", observationKeySha256=None)
        self.write_policy()
        self.bundle.pop("stage", None)
        self.write_bundle()

    def write_local_observation(self):
        path = self.control / subject.OBSERVATION_FILE
        path.write_bytes(js(self.payload))
        path.chmod(0o600)

    def test_managed_local_observation_needs_no_signer(self):
        self.enable_local_policy()
        self.assertEqual(self.cmd()["blocker"], "NO_TRUSTED_STAGE_OBSERVATION")
        self.write_local_observation()
        derived = dict(candidate=None, inner_sha256=None, plan_sha256=None, project=None)
        self.assertEqual(self.cmd(claim=False, **derived)["state"], "READY_FOR_HANDOFF")
        self.assertEqual(self.cmd(**derived)["state"], "HANDOFF_RECORDED")
        self.assertEqual(json.loads(self.record.read_bytes())["projectId"], PROJECT)
        self.assertEqual(self.cmd(**derived)["state"], "OBSERVE_ONLY")

    def test_local_proof_bad_mode_wrong_project_and_unknown_block(self):
        self.policy.update(evidenceMode="local", observationKeySha256=None)
        self.write_policy()
        self.assertEqual(self.cmd()["blocker"], "STAGE_EVIDENCE_MODE_MISMATCH")
        self.bundle.pop("stage")
        self.write_bundle()
        self.payload["projectPersistence"] = "sqlite"
        self.write_local_observation()
        self.assertEqual(self.cmd()["blocker"], "STAGE_PROJECT_PROOF_MISSING_OR_MISMATCH")
        self.payload["projectPersistence"] = "postgres@1"
        self.payload["runs"][0]["state"] = "unknown"
        self.write_local_observation()
        self.assertEqual(self.cmd()["blocker"], "UNKNOWN_RUN_DO_NOT_RETRY")
        (self.control / subject.OBSERVATION_FILE).chmod(0o644)
        self.assertEqual(self.cmd()["blocker"], "UNTRUSTED_STAGE_CONTROL")
        self.assertFalse(self.record.exists())

    def test_local_inventory_incomplete_stale_or_tampered_stays_blocked(self):
        self.enable_local_policy()
        old = self.payload["issuedAt"]
        self.payload["issuedAt"] = "2000-01-01T00:00:00Z"
        self.write_local_observation()
        self.assertEqual(self.cmd()["blocker"], "STAGE_OBSERVATION_EXPIRED_OR_FUTURE")
        self.payload["issuedAt"] = old
        self.payload["runs"][0]["runId"] = "foreign-run"
        self.write_local_observation()
        self.assertEqual(self.cmd()["blocker"], "STAGE_RUN_INVENTORY_MISMATCH")
        self.assertFalse(self.record.exists())

    def test_untrusted_control_and_replaced_doctor_never_authorize(self):
        wrong = self.scratch / "bogus-doctor.py"
        wrong.write_text("raise AssertionError('DO NOT EXECUTE')")
        self.assertEqual(self.cmd(doctor=wrong)["blocker"], "DOCTOR_CHECKSUM_MISMATCH")
        (self.control / subject.POLICY_FILE).chmod(0o644)
        self.assertEqual(self.cmd()["blocker"], "UNTRUSTED_STAGE_CONTROL")
        self.assertFalse(self.record.exists())


if __name__ == "__main__":
    unittest.main()
