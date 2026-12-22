#!/usr/bin/env python3
"""One local Fundlix Stage handoff. No provider, network, service, or release calls."""

import argparse
import base64
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
import pathlib
import re
import stat
import sys
import zipfile


# Pin the reviewed Release Doctor implementation; never run candidate code.
DOCTOR_SHA256 = "34bc6b2d9bd303c438a5491a99aa1ea270c8928246ba87dc4101ea78b8086706"
POLICY_FILE = "stage-target.json"
OBSERVATION_FILE = "stage-observation.json"
DEFAULT_VERSION_BUDGET = 200
MAX_SAFE_INTEGER = 2**53 - 1
VERSION_BUDGET_ERROR = "STAGE_VERSION_BUDGET_MISMATCH"
HEX40 = re.compile(r"[a-f0-9]{40}")
HEX64 = re.compile(r"[a-f0-9]{64}")
UUID = re.compile(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}")
VERSION = re.compile(r"(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}")
TARGET = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")


class Block(Exception):
    pass


class VersionBudgetMismatch(Block):
    def __init__(self, frozen, registered):
        super().__init__(VERSION_BUDGET_ERROR)
        self.values = {"frozenVersionBudget": frozen, "registeredVersionBudget": registered}


class Parser(argparse.ArgumentParser):
    def error(self, _message):
        raise Block("INVALID_ARGUMENTS")


def require(condition, code):
    if not condition:
        raise Block(code)


def matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def digest(data):
    return hashlib.sha256(data).hexdigest()


def decode(data):
    def distinct(pairs):
        result = {}
        for name, value in pairs:
            require(name not in result, "DUPLICATE_JSON_KEY")
            result[name] = value
        return result

    def reject_constant(_):
        raise Block("INVALID_JSON")

    return json.loads(data, object_pairs_hook=distinct, parse_constant=reject_constant)


def bound_size(binding):
    """Old authenticated bindings have no count and always represent exactly ten cases."""
    value = binding.get("questionCount", 10)
    require(type(value) is int and value in (10, 20, 30), "INVALID_FROZEN_QUESTION_COUNT")
    return value

POLICY_FIELDS = ("questionCount", "minPassRateBps", "minQualified")

def bound_policy(binding):
    if "questionCount" not in binding:
        require(not any(k in binding for k in POLICY_FIELDS[1:]), "INVALID_FROZEN_QUALIFICATION")
        return {}
    n = bound_size(binding)
    rate, minimum = binding.get("minPassRateBps"), binding.get("minQualified")
    require(type(rate) is int and 9000 <= rate <= 10000 and type(minimum) is int
            and minimum == (n * rate + 9999) // 10000, "INVALID_FROZEN_QUALIFICATION")
    return {k: binding[k] for k in POLICY_FIELDS}

def claim_size_matches(claim, binding):
    return bound_policy(claim) == bound_policy(binding)

def verified_tasks(raw, binding):
    require(digest(raw) == binding["tasksSha256"], "TASKS_CHANGED_AFTER_VERIFICATION")
    tasks = decode(raw)["tasks"]
    require(type(tasks) is list and len(tasks) == bound_size(binding), "FROZEN_BATCH_SIZE_MISMATCH")
    return tasks

def valid_version_budget(value):
    return type(value) is int and 10 <= value <= MAX_SAFE_INTEGER


def check_frozen_budget(plan_bytes, expected_sha256, registered):
    require(valid_version_budget(registered), "VERSION_BUDGET_NOT_REGISTERED")
    require(digest(plan_bytes) == expected_sha256, "PLAN_CHANGED_AFTER_VERIFICATION")
    profile = decode(plan_bytes)["profile"]
    frozen = profile.get("maxRequestsPerVersion")
    require(profile.get("model") == "gpt-6.3-astra"
            and type(profile.get("maxRequestsPerCase")) is int
            and profile["maxRequestsPerCase"] == 1
            and valid_version_budget(frozen), "STAGE_BUDGET_NOT_BOUND")
    if frozen != registered:
        raise VersionBudgetMismatch(frozen, registered)
    return frozen


def absolute(path):
    p = pathlib.Path(path)
    require(p.is_absolute() and p.resolve(strict=True) == p, "CANONICAL_PATH_REQUIRED")
    return p


def read_regular(path, limit, *, dir_fd=None, owner_only=False):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dir_fd)
    with os.fdopen(fd, "rb") as stream:
        meta = os.fstat(stream.fileno())
        require(stat.S_ISREG(meta.st_mode) and meta.st_size <= limit, "INVALID_EVIDENCE_FILE")
        if owner_only:
            require(meta.st_uid == os.geteuid() and meta.st_mode & 0o077 == 0,
                    "UNTRUSTED_STAGE_CONTROL")
        data = stream.read(limit + 1)
    require(len(data) <= limit, "EVIDENCE_FILE_TOO_LARGE")
    return data


def managed_progress(raw, candidate, run_ids):
    """Parse append-only intent facts; legacy uncorrelated intent is never recoverable."""
    require(not raw or raw.endswith(b"\n"),"INCOMPLETE_PROGRESS_RECORD")
    attempts={}; pending={}; no_launch={}; sent=set(); conflicts=set(); owner=False
    for line in raw.splitlines():
        r=decode(line)
        require(isinstance(r,list) and len(r) in (3,4) and r[0]==candidate and r[1] in run_ids,
                "PROGRESS_RECORD_MISMATCH")
        _,rid,kind,*extra=r
        if kind=="owner":
            require(not extra and not owner,"PROGRESS_RECORD_MISMATCH");owner=True
        elif kind=="intent":
            nonce=extra[0] if extra else None
            require(rid not in pending and rid not in sent and
                    (not extra or matches(HEX64,nonce)) and attempts.get(rid,0)<2 and
                    (not attempts.get(rid) or (extra and rid in no_launch)),
                    "PROGRESS_RECORD_MISMATCH")
            attempts[rid]=attempts.get(rid,0)+1
            pending[rid]=nonce;no_launch.pop(rid,None)
        elif kind=="never-launched":
            require(len(extra)==1 and matches(HEX64,extra[0]) and
                    rid in pending and rid not in conflicts and pending[rid]==extra[0], "PROGRESS_RECORD_MISMATCH")
            no_launch[rid]=pending.pop(rid)
        elif kind=="pg-conflict":
            require(len(extra)==1 and matches(HEX64,extra[0]) and no_launch.get(rid)==extra[0],
                    "PROGRESS_RECORD_MISMATCH")
            pending[rid]=no_launch.pop(rid);conflicts.add(rid)
        elif kind=="sent":
            require(not extra and rid in pending,"PROGRESS_RECORD_MISMATCH")
            sent.add(rid);pending.pop(rid)
        else: raise Block("PROGRESS_RECORD_MISMATCH")
    return owner, attempts, pending, no_launch, sent

def trusted_doctor(path):
    source = read_regular(absolute(path), 256 * 1024)
    require(digest(source) == DOCTOR_SHA256, "DOCTOR_CHECKSUM_MISMATCH")
    module = {"__name__": "_verified_fundlix_release_doctor"}
    # Execute the same audited bytes just checked; no length of a mutable file is trusted.
    exec(compile(source, "<pinned-release-doctor>", "exec"), module)
    return module


def response(state, blocker, counts=None):
    return {
        "state": state,
        "blocker": blocker,
        "counts": counts if counts is not None else {
            "sent": None, "originals": None, "qualified": None
        },
        "willDispatch": False,
        "releaseAuthorized": False,
    }


def local_observation(control, doctor, binding, root, bundle):
    try:
        observed = decode(read_regular(
            OBSERVATION_FILE, 64 * 1024, dir_fd=control, owner_only=True
        ))
    except FileNotFoundError:
        raise Block("NO_TRUSTED_STAGE_OBSERVATION") from None
    require(observed["schema"] == "fundlix.stage-observation/v1"
            and observed["binding"] == binding
            and claim_size_matches(observed["binding"],binding)
            and observed["scope"] == "observe-frozen-batch", "STAGE_OBSERVATION_MISMATCH")
    require(observed["stageOnly"] is True and observed["isolated"] is True
            and observed["singleExecutor"] is True and observed["productionAccess"] is False
            and observed["mailEnabled"] is False and observed["schedulerEnabled"] is False
            and observed["providerProfile"] == "gpt-6.3-astra", "STAGE_NOT_ISOLATED")
    issued, expires = (doctor["stamp"](observed[name]) for name in ("issuedAt", "expiresAt"))
    now = datetime.now(timezone.utc)
    require(issued <= now < expires and expires - issued <= timedelta(minutes=15),
            "STAGE_OBSERVATION_EXPIRED_OR_FUTURE")
    raw = doctor["filebytes"](root, bundle["files"]["tasks"]["path"], "tasks.json", 2 * 1024 * 1024)
    pairs = {(x["caseId"], x["runId"]) for x in verified_tasks(raw, binding)}
    runs = observed["runs"]
    require(isinstance(runs, list) and len(runs) == len(pairs) == bound_size(binding)
            and { (x["caseId"], x["runId"]) for x in runs } == pairs
            and all(set(row) == {"caseId", "runId", "state"} and row["state"]
                    in {"not_sent", "sent", "unknown", "failed", "returned"} for row in runs),
            "STAGE_RUN_INVENTORY_MISMATCH")
    states = {row["state"] for row in runs}
    if "unknown" in states:
        return observed, response("OBSERVE_ONLY", "UNKNOWN_RUN_DO_NOT_RETRY")
    if states != {"not_sent"}:
        return observed, response("OBSERVE_ONLY", "EXISTING_RUNS_NO_NEW_HANDOFF")
    return observed, None

def handoff(args):
    require(all(value is None or matches(pattern, value) for pattern, value in (
        (HEX40, args.candidate), (HEX64, args.inner_sha256),
        (HEX64, args.plan_sha256), (UUID, args.project),
    )), "INPUT_BINDING_INVALID")
    control = os.open(absolute(args.control_dir), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        meta = os.fstat(control)
        require(meta.st_uid == os.geteuid() and meta.st_mode & 0o777 == 0o700,
                "UNTRUSTED_STAGE_CONTROL")
        try:
            policy = decode(read_regular(POLICY_FILE, 4096, dir_fd=control, owner_only=True))
        except FileNotFoundError:
            raise Block("STAGE_TARGET_NOT_REGISTERED") from None
        require(set(policy) == {"schema", "projectId", "targetId", "evidenceMode", "observationKeySha256"}
                and policy["schema"] == "fundlix.stage-handoff-policy/v1"
                and matches(UUID, policy["projectId"]) and matches(TARGET, policy["targetId"])
                and ((policy["evidenceMode"] == "local" and policy["observationKeySha256"] is None)
                     or (policy["evidenceMode"] == "signed"
                         and matches(HEX64, policy["observationKeySha256"]))), "INVALID_STAGE_POLICY")
        project = policy["projectId"]
        require(args.project is None or args.project == project, "PROJECT_NOT_APPROVED_ON_STAGE")

        root = absolute(args.evidence_dir)
        require(root.is_dir(), "INVALID_EVIDENCE_DIR")
        bundle = decode(read_regular(absolute(args.bundle), 2 * 1024 * 1024))
        doctor = trusted_doctor(args.doctor)
        if policy["evidenceMode"] == "local":
            require(bundle.get("stage") is None, "STAGE_EVIDENCE_MODE_MISMATCH")
        try:
            verified = doctor["check"](bundle, root, policy["observationKeySha256"])
            plan_file = bundle["files"]["plan"]["path"]
            plan_bytes = doctor["filebytes"](
                root, plan_file, pathlib.PurePosixPath(plan_file).name, 2 * 1024 * 1024
            )
        except doctor["Stop"] as error:
            # Pinned upstream returns stable machine codes, never echo arbitrary input.
            code = str(error)
            raise Block(code if re.fullmatch(r"[A-Z0-9_]{1,80}", code) else "DOCTOR_REJECTED") from None
        binding = verified["binding"]
        require(all(expected is None or expected == actual for expected, actual in (
            (args.candidate, binding["sha"]), (args.inner_sha256, binding["tarSha256"]),
            (args.plan_sha256, binding["planSha256"]),
        )) and matches(VERSION, binding["version"]), "CANDIDATE_HANDOFF_MISMATCH")
        check_frozen_budget(plan_bytes, binding["planSha256"],
                            getattr(args, "authorized_budget", DEFAULT_VERSION_BUDGET))

        if policy["evidenceMode"] == "local":
            try:
                observed, no_handoff = local_observation(control, doctor, binding, root, bundle)
            except doctor["Stop"]:
                raise Block("INVALID_STAGE_OBSERVATION") from None
            counts = {"sent": 0, "originals": 0, "qualified": 0}
        else:
            if verified["state"] == "WAIT_STAGE":
                return response("BLOCKED", "NO_AUTHENTICATED_STAGE_BINDING")
            # Decode the same payload bytes the pinned Doctor has verified.
            observed = decode(base64.b64decode(bundle["stage"]["payloadBase64"], validate=True))
            counts = verified["counts"]
            no_handoff = (response(
                "OBSERVE_ONLY", verified["blocker"] or "EXISTING_RUNS_NO_NEW_HANDOFF", counts
            ) if verified["state"] != "READY_FOR_EXECUTOR" else None)

        require(observed.get("projectId") == project
                and observed.get("stageTargetId") == policy["targetId"]
                and observed.get("projectPersistence") == "postgres@1",
                "STAGE_PROJECT_PROOF_MISSING_OR_MISMATCH")
        if no_handoff is not None:
            return no_handoff
        require(counts == {"sent": 0, "originals": 0, "qualified": 0}, "UNSENT_INVENTORY_REQUIRED")

        # Only one handoff per version in this authoritative Stage directory,
        # even if a competing caller supplies a different candidate or plan.
        name = "v" + binding["version"] + ".claim.json"
        if not args.claim:
            try:
                os.stat(name, dir_fd=control, follow_symlinks=False)
            except FileNotFoundError:
                return response("READY_FOR_HANDOFF", None, counts)
            return response("OBSERVE_ONLY", "VERSION_HANDOFF_EXISTS", counts)

        try:
            fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                         0o600, dir_fd=control)
        except FileExistsError:
            return response("OBSERVE_ONLY", "VERSION_HANDOFF_EXISTS", counts)
        try:
            with os.fdopen(fd, "wb") as stream:
                record = {
                    "schema": "fundlix.stage-handoff-claim/v1",
                    "candidate": binding["sha"],
                    "version": binding["version"],
                    "innerSha256": binding["tarSha256"],
                    "planSha256": binding["planSha256"],
                    "tasksSha256": binding["tasksSha256"],
                    "projectId": project,
                    "targetId": policy["targetId"],
                }
                record.update(bound_policy(binding))
                if getattr(args, "managed_executor", False):
                    record["executor"] = "fundlix-managed-stage/v1"
                stream.write((json.dumps(record, sort_keys=True) + "\n").encode())
                stream.flush()
                os.fsync(stream.fileno())
            os.fsync(control)
        except OSError:
            # A partial or uncertain record is sticky. Do not remove it or try again.
            return response("OBSERVE_ONLY", "HANDOFF_RECORD_UNCERTAIN", counts)
        return response("HANDOFF_RECORDED", None, counts)
    finally:
        os.close(control)


def main():
    parser = Parser(description=__doc__)
    for arg in ("control-dir", "evidence-dir", "bundle"):
        parser.add_argument("--" + arg, required=True)
    for arg in ("candidate", "inner-sha256", "plan-sha256", "project"):
        parser.add_argument("--" + arg, help="optional assertion on verified evidence")
    parser.add_argument("--doctor", default=pathlib.Path(__file__).resolve().with_name("release_doctor.py"))
    parser.add_argument("--claim", action="store_true", help="record one local handoff; never dispatch")
    try:
        result = handoff(parser.parse_args())
    except VersionBudgetMismatch as error:
        result = response("BLOCKED", VERSION_BUDGET_ERROR) | error.values
    except Block as error:
        result = response("BLOCKED", str(error))
    except (OSError, KeyError, TypeError, ValueError, AttributeError, RuntimeError,
            IndexError, zipfile.BadZipFile):
        result = response("BLOCKED", "INVALID_OR_UNAVAILABLE_EVIDENCE")
    print(json.dumps(result, separators=(",", ":")))
    return 0 if result["state"] in {"READY_FOR_HANDOFF", "HANDOFF_RECORDED"} else 2


if __name__ == "__main__":
    sys.exit(main())
