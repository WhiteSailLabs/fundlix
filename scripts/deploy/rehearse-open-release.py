#!/usr/bin/env python3
"""Rehearse two releases against scratch state. Requires Python 3.12+ and Node."""

import argparse
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import re
import select
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import tempfile


PINNED_NODE = "26.15.1"
HOSTED_PROFILE = "fundlix-hosted-deployment-rehearsal@3"
INSTALLED_RELEASE = "fundlix-installed-release@1"
STABLE_VERSION = r"(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}"
HOSTED_ROLES = ("web", "worker")
OPTIONAL_SLOTS = ("wind", "paid-search", "mail")
SLOT_STATUS = ("verified-present", "missing", "empty", "wrong-environment", "permission-unverified")
PARITY_STATUS = ("match", "mismatch", "unknown")


class RehearsalError(Exception):
    pass


class ReaderStartError(RehearsalError):
    pass


def require(condition, message):
    if not condition:
        raise RehearsalError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def install(root, archive, expected_commit, expected_tree, expected_digest, runtime):
    require(all(re.fullmatch(r"[0-9a-f]{40}", pin) for pin in (expected_commit, expected_tree))
            and re.fullmatch(r"[0-9a-f]{64}", expected_digest), "invalid release pins")
    target = root / expected_digest
    # The opened file supplies both the hash and the archive to the extractor.
    # Callers supply immutable, locally built artifacts in private directories.
    with open(archive, "rb") as source:
        require(hashlib.file_digest(source, "sha256").hexdigest() == expected_digest,
                "artifact digest mismatch")
        source.seek(0)
        target.mkdir()
        with tarfile.open(fileobj=source, mode="r:gz") as package:
            package.extractall(target, filter="data")
    receipt = {}
    for line in (target / "release.receipt").read_text().splitlines():
        key, value = line.split("=", 1)
        require(key not in receipt, "duplicate release receipt field")
        receipt[key] = value
    for key, expected in (("commit", expected_commit), ("tree", expected_tree),
                          ("node", runtime["version"]), ("platform", runtime["platform"]),
                          ("lock_sha256", digest((target / "package-lock.json").read_bytes()))):
        require(receipt.get(key) == expected, f"release receipt mismatch: {key}")
    return expected_digest


def save_json(path, data):
    path.write_text(json.dumps(data, sort_keys=True) + "\n")


def seed(host, release, case, node, env):
    host.mkdir()
    state = host / "state"
    result = subprocess.run(
        [node, release / "dist/src/cli.mjs", "--case", case, "--output", state],
        cwd=host, env=env, capture_output=True, timeout=45, check=True)
    output = json.loads(result.stdout)
    selected = [row for row in output["cases"] if row["caseId"] == case]
    require(output["mode"] == "fixture" and len(selected) == 1
            and selected[0]["status"] == "completed", "CLI fixture did not complete")
    run = selected[0]
    directory = Path(run["directory"]).resolve()
    require(directory.parent == state.resolve(), "unexpected synthetic run directory")
    report = run["receipt"]
    require(re.fullmatch(r"[0-9a-f]{64}", report["sha256"])
            and re.fullmatch(r"artifact:sha256:[0-9a-f]{64}", report["artifactId"]),
            "invalid saved report identity")
    config = {"run": str(directory.relative_to(host.resolve())), "report": report["sha256"],
              "artifactId": report["artifactId"]}
    save_json(host / "previous.json", config)
    save_json(host / "candidate.json", {**config, "revision": "candidate"})
    return config


def probe(host, releases, node, env):
    # Reopen the pointer and immutable config on each cold process start.
    binding = current(host)["active"]
    release = releases / binding["artifact"]
    config = json.loads((host / binding["config"]).read_bytes())
    with subprocess.Popen(
        [node, release / "dist/src/reader-cli.mjs", "--run", host / config["run"], "--port", "0"],
        env=env, cwd=host, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as reader:
        try:
            if not select.select([reader.stdout], [], [], 12)[0]:
                raise RehearsalError("reader readiness timeout")
            line = reader.stdout.readline()
            if not line:
                # Distinguish the expected configuration rejection from a missing runtime,
                # permission failure, unhandled exception or damaged reader executable.
                code = reader.wait(timeout=3)
                if code == 1 and reader.stderr.read().strip() == b"READER_START_FAILED":
                    raise ReaderStartError("reader rejected run directory")
                raise RehearsalError("unexpected reader startup failure")
            announcement = json.loads(line)
            origin = re.fullmatch(r"http://127\.0\.0\.1:([0-9]{1,5})", announcement["origin"])
            require(origin and announcement["readOnly"] is True and announcement["modelCalls"] == 0,
                    "unexpected reader readiness contract")
            connection = http.client.HTTPConnection("127.0.0.1", int(origin[1]), timeout=5)
            try:
                connection.request("GET", "/artifacts/" + config["artifactId"])
                response = connection.getresponse()
                require(response.status == 200 and response.getheader("ETag") == '"' + config["report"] + '"'
                        and digest(response.read()) == config["report"], "saved report health check failed")
            finally:
                connection.close()
        finally:
            if reader.poll() is None:
                reader.terminate()
                try:
                    reader.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    reader.kill()
                    reader.wait()
    return binding


def current(host):
    pointer = host / "current.json"
    return json.loads(pointer.read_bytes()) if pointer.exists() else None


def switch(host, binding, *, pending=False, fallback=None):
    # Keep the code/config pair and its recovery decision in the same atomic write.
    selection = {"active": binding}
    if pending:
        selection["pending"] = {"fallback": fallback}
    temporary = host / "current.next"
    with temporary.open("w") as output:
        json.dump(selection, output, sort_keys=True)
        output.flush()
        os.fsync(output.fileno())
    temporary.replace(host / "current.json")
    directory = os.open(host, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def recover(host, health):
    selection = current(host)
    if not selection:
        return None
    if "pending" not in selection:
        return selection["active"]
    previous = selection["pending"]["fallback"]
    if previous is None:
        (host / "current.json").unlink()
        return None
    # Keep recovery pending until the restored reader serves its expected bytes.
    switch(host, previous, pending=True, fallback=previous)
    try:
        require(health(host) == previous, "restored binding identity mismatch")
    except Exception as error:
        raise RehearsalError("rollback health check failed") from error
    switch(host, previous)
    return previous


def activate(host, binding, health):
    previous = recover(host, health)
    switch(host, binding, pending=True, fallback=previous)
    try:
        require(health(host) == binding, "selected binding identity mismatch")
    except Exception:
        recover(host, health)
        raise
    switch(host, binding)


def interrupt_activation(host, candidate, previous, health):
    pid = os.fork()
    if pid == 0:
        try:
            # Terminate the controller after the rename, before any readiness ack.
            activate(host, candidate, lambda _host: os.kill(os.getpid(), signal.SIGKILL))
        finally:
            os._exit(2)
    _, status = os.waitpid(pid, 0)
    require(os.waitstatus_to_exitcode(status) == -signal.SIGKILL,
            "activation process did not reach the interruption point")
    require(current(host) == {"active": candidate, "pending": {"fallback": previous}},
            "interrupted activation was not recoverable")
    # This process recovers using the persisted manifest and launches a new reader.
    require(recover(host, health) == previous and current(host) == {"active": previous},
            "interrupted activation did not restore the healthy binding")


def rehearse(root, previous_pins, candidate_pins):
    node = shutil.which("node")
    require(node, "Node executable unavailable")
    env = {"PATH": os.defpath, "HOME": str(root), "NODE_NO_WARNINGS": "1"}
    runtime = json.loads(subprocess.check_output([node, "-p",
        'JSON.stringify({version:process.versions.node,platform:process.platform+"/"+process.arch})'],
        cwd=root, env=env, timeout=5))
    # Two old receipts could match an equally old local interpreter.
    require(runtime["version"] == PINNED_NODE, f"unqualified Node: expected {PINNED_NODE}")
    releases = root / "releases"
    releases.mkdir()
    require(previous_pins[-1] != candidate_pins[-1], "a code rollback needs distinct artifact digests")
    previous = install(releases, *previous_pins, runtime)
    candidate = install(releases, *candidate_pins, runtime)
    old = {"artifact": previous, "config": "previous.json"}
    new = {"artifact": candidate, "config": "candidate.json"}
    def health(host):
        return probe(host, releases, node, env)

    stage, production = root / "stage-fixture", root / "production-fixture"
    stage_config = seed(stage, releases / previous, "T1", node, env)
    production_config = seed(production, releases / previous, "T2", node, env)
    require(stage_config["report"] != production_config["report"], "fixture reports must differ")
    activate(stage, old, health)
    activate(production, old, health)

    # The candidate reader itself must reject this uninitialized synthetic run.
    save_json(stage / "invalid.json", {**stage_config, "run": "missing-run"})
    try:
        activate(stage, {"artifact": candidate, "config": "invalid.json"}, health)
    except ReaderStartError:
        require(current(stage) == {"active": old}, "previous pair not restored")
    else:
        raise RehearsalError("unhealthy candidate unexpectedly activated")
    interrupt_activation(stage, new, old, health)
    require(health(production) == old, "independent fixture was changed by rollback")
    activate(stage, new, health)
    activate(production, new, health)
    for host in (stage, production):
        require(health(host) == new, "cold restart did not reopen candidate")
    return {"previousCommit": previous_pins[1], "previousSha256": previous,
            "candidateCommit": candidate_pins[1], "candidateSha256": candidate,
            "toolchain": runtime, "distinctFixtureReports": 2, "candidateHealthyBindings": 2,
            "observedCandidateStartupRejection": True, "restoredPreviousArtifactAndConfig": True,
            "interruptedActivationRecovered": True, "independentFixtureStayedHealthy": True,
            "healthyCandidateColdRestarts": 2}


def fields(value, *keys):
    return type(value) is dict and set(value) == set(keys)


def hex_value(value, size):
    return type(value) is str and re.fullmatch(r"[0-9a-f]{"+str(size)+r"}", value) is not None


def release_identity(value):
    return (fields(value, "schema", "version", "commit", "tree", "archiveSha256")
            and value["schema"] == INSTALLED_RELEASE
            and type(value["version"]) is str
            and re.fullmatch(STABLE_VERSION, value["version"]) is not None
            and hex_value(value["commit"], 40) and hex_value(value["tree"], 40)
            and hex_value(value["archiveSha256"], 64))


def hosted_observation(value, role):
    return value is None or (
        fields(value, "role", "mode", "identity")
        and value["role"] == role and value["mode"] in ("live", "offline")
        and release_identity(value["identity"]))


def environment_profile(value):
    return (fields(value, "supervisor", "binding", "installed", "journal", "observation")
            and value["supervisor"] in ("missing", "fixed")
            and (value["binding"] is None or (
                fields(value["binding"], "configuration", "project", "database")
                and all(hex_value(item, 64) for item in value["binding"].values())))
            and (value["installed"] is None or release_identity(value["installed"]))
            and value["journal"] in ("none", "unresolved", "reconciled")
            and fields(value["observation"], "complete", "activation", "web", "worker", "schedulers", "legacyServices", "queue")
            and type(value["observation"]["complete"]) is bool
            and (value["observation"]["activation"] is None or hex_value(value["observation"]["activation"], 64))
            and all(type(value["observation"][k]) is int and 0 <= value["observation"][k] <= 10
                    for k in ("schedulers", "legacyServices"))
            and value["observation"]["queue"] in ("clear", "busy", "unknown")
            and hosted_observation(value["observation"]["web"], "web")
            and hosted_observation(value["observation"]["worker"], "scheduled-worker"))


def compare_approved_business_entries(approved, read_stage, read_production):
    """Local helper for the existing trusted inventory collector, never a CLI or a KV client.

    An approved opaque alias addresses one business entry, not a path or
    credential identity. Reader callbacks must look up only that alias and
    return independently verified local bytes or report unavailability.
    """
    if (type(approved) not in (tuple, list) or not approved or len(approved) > 64
            or not all(type(alias) is str and re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", alias)
                       for alias in approved) or len(set(approved)) != len(approved)):
        return "unknown"
    unknown = mismatch = False
    for alias in approved:
        try:
            stage, production = read_stage(alias), read_production(alias)
        except (OSError, LookupError, ValueError, RuntimeError):
            unknown = True
            continue
        if not all(fields(row, "kind", "verified", "name", "value")
                   and row["kind"] == "approved-business-kv" and row["verified"] is True
                   and type(row["name"]) is bytes and 0 < len(row["name"]) <= 8192
                   and type(row["value"]) is bytes and 0 < len(row["value"]) <= 2**20
                   for row in (stage, production)):
            unknown = True
            continue
        equal_name = hmac.compare_digest(stage["name"], production["name"])
        equal_value = hmac.compare_digest(stage["value"], production["value"])
        mismatch |= not (equal_name and equal_value)
    return "mismatch" if mismatch else "unknown" if unknown else "match"


def valid_config_policy(value):
    return (fields(value, "features", "businessParityRequired", "kvSelectionRevision")
            and type(value["businessParityRequired"]) is bool
            and type(value["kvSelectionRevision"]) is str
            and re.fullmatch(r"[A-Za-z0-9._-]{1,80}", value["kvSelectionRevision"]) is not None
            and fields(value["features"], *HOSTED_ROLES)
            and all(type(features) is list and len(features) <= len(OPTIONAL_SLOTS)
                    and all(feature in OPTIONAL_SLOTS for feature in features)
                    and len(set(features)) == len(features) for features in value["features"].values()))


def configuration_diagnostics(name, env, expected, policy, inventory):
    result = []
    def record(code, next_step, **details):
        result.append({"code": code, "next": next_step, **details})
        return result

    if env["supervisor"] != "fixed":
        record("HOSTED_SUPERVISOR_REQUIRED", "REGISTER_EXISTING_SUPERVISOR")
    if env["binding"] is None:
        record("HOSTED_CONFIGURATION_MISSING", "CHECK_ENVIRONMENT_CONFIGURATION")
    if result:
        return result
    if not fields(inventory, "source", "environment", "identity", "binding", "selection",
                  "ownerProject", "roles", "parity"):
        return record("HOSTED_CONFIG_INVENTORY_UNAVAILABLE", "READ_AUTHORIZED_CONFIGURATION_INVENTORY")
    if inventory["source"] != "trusted-local-inventory":
        return record("HOSTED_CONFIG_INVENTORY_UNBOUND", "READ_CONFIGURATION_FOR_EXACT_RELEASE")
    if inventory["environment"] != name:
        return record("HOSTED_CONFIG_WRONG_ENVIRONMENT", "SELECT_THIS_ENVIRONMENT_INVENTORY")
    if (inventory["identity"] != expected or inventory["binding"] != env["binding"]
            or not fields(inventory["roles"], *HOSTED_ROLES)):
        return record("HOSTED_CONFIG_INVENTORY_UNBOUND", "READ_CONFIGURATION_FOR_EXACT_RELEASE")
    # Exact selected features, parity scope and current non-secret KV metadata
    # revision must have been read together. Do not inspect stale role/slot rows.
    selection = inventory["selection"]
    if (not valid_config_policy(selection)
            or selection["kvSelectionRevision"] != policy["kvSelectionRevision"]
            or selection["businessParityRequired"] != policy["businessParityRequired"]
            or any(set(selection["features"][role]) != set(policy["features"][role]) for role in HOSTED_ROLES)):
        return record("HOSTED_CONFIG_SELECTION_STALE", "REOBSERVE_SELECTED_CONFIGURATION")
    if inventory["ownerProject"] != "verified":
        record("HOSTED_OWNER_PROJECT_UNVERIFIED", "VERIFY_EXISTING_OWNER_AND_PROJECT")
    for role in HOSTED_ROLES:
        row = inventory["roles"][role]
        if not fields(row, "binding", "nativeModelRoute", "slots") or row["binding"] != "verified":
            record("HOSTED_ROLE_BINDING_UNVERIFIED", "VERIFY_EXISTING_SERVICE_BINDING", component=role)
            continue
        if row["nativeModelRoute"] != "verified-native":
            code = ("HOSTED_NATIVE_MODEL_ROUTE_WRONG_ENVIRONMENT" if row["nativeModelRoute"] == "wrong-environment"
                    else "HOSTED_NATIVE_MODEL_ROUTE_UNVERIFIED")
            record(code, "CHECK_REGISTERED_NATIVE_MODEL_ROUTE", component=role)
        slots = row["slots"]
        if type(slots) is not dict or not all(slot in ("native-model", *OPTIONAL_SLOTS) for slot in slots):
            record("HOSTED_CONFIG_SLOT_STATUS_INVALID", "READ_AUTHORIZED_CONFIGURATION_INVENTORY", component=role)
            continue
        selected = ("native-model", *(feature for feature in OPTIONAL_SLOTS if feature in policy["features"][role]))
        for slot in selected:
            status = slots.get(slot, "permission-unverified")
            if status == "verified-present":
                continue
            if status not in SLOT_STATUS:
                record("HOSTED_CONFIG_SLOT_STATUS_INVALID", "READ_AUTHORIZED_CONFIGURATION_INVENTORY",
                       component=role, slot=slot)
                continue
            code, next_step = {
                "missing": ("HOSTED_REQUIRED_SLOT_MISSING", "CONFIGURE_MISSING_AUTHORIZED_SLOT"),
                "empty": ("HOSTED_REQUIRED_SLOT_EMPTY", "CHECK_AUTHORIZED_SLOT_CONTENT"),
                "wrong-environment": ("HOSTED_REQUIRED_SLOT_WRONG_ENVIRONMENT", "CHECK_ENVIRONMENT_SCOPE"),
                "permission-unverified": ("HOSTED_REQUIRED_SLOT_PERMISSION_UNVERIFIED", "VERIFY_EXISTING_READ_AUTHORITY"),
            }[status]
            # Only fixed publicly known role/feature aliases, never inventory names.
            record(code, next_step, component=role, slot=slot)
    if policy["businessParityRequired"] and inventory["parity"] != "match":
        parity = inventory["parity"] if inventory["parity"] in PARITY_STATUS else "unknown"
        code = "HOSTED_BUSINESS_PARITY_MISMATCH" if parity == "mismatch" else "HOSTED_BUSINESS_PARITY_UNKNOWN"
        record(code, "CHECK_APPROVED_BUSINESS_PARITY_LOCALLY", parity=parity)
    return result


def assess_hosted_environment(name, env, expected, policy, diagnostics):
    obs = env["observation"]
    web, worker = (obs[key] for key in ("web", "worker"))
    verified_config = {}
    actual = {
        key: None if observed is None else {
            "version": observed["identity"]["version"],
            "archiveSha256": observed["identity"]["archiveSha256"]
        } for key, observed in (("web", web), ("worker", worker))
    } if obs["complete"] else {"web": None, "worker": None}

    def decision(state, code, next_step, extra=None):
        return {"environment": name, "state": state, "code": code, "next": next_step,
                "expected": {"version": expected["version"], "archiveSha256": expected["archiveSha256"]},
                "actual": actual, **verified_config, **(extra or {})}

    if diagnostics:
        first = diagnostics[0]
        return decision("blocked", first["code"], first["next"], first)
    if policy["businessParityRequired"]:
        verified_config["parity"] = "match"
    if not obs["complete"]:
        return decision("unknown", "HOSTED_READBACK_INCOMPLETE", "REOBSERVE_SAME_DEPLOYMENT")
    if obs["schedulers"] > 1:
        return decision("blocked", "HOSTED_MULTIPLE_SCHEDULERS", "VERIFY_SINGLE_SCHEDULER")
    if any(item["mode"] != "live" for item in (web, worker) if item is not None):
        return decision("blocked", "HOSTED_OFFLINE_FORBIDDEN", "FIX_HOSTED_SERVICE_MODE")
    identities = [item["identity"] for item in (web, worker) if item is not None]
    exact = identities == [expected, expected] and obs["schedulers"] == 1 and obs["activation"] is not None
    if env["installed"] is not None and env["installed"] != expected:
        return decision("blocked", "HOSTED_INSTALLED_ARTIFACT_MISMATCH", "VERIFY_OFFICIAL_ARTIFACT_AND_INSTALL")
    if exact and env["installed"] == expected and not obs["legacyServices"]:
        return decision("applied", "HOSTED_ALREADY_APPLIED", "READ_EXISTING_ACCEPTANCE")
    def order(identity):
        return tuple(map(int, identity["version"].split(".")))
    if any(item != expected and order(item) >= order(expected) for item in identities):
        return decision("blocked", "HOSTED_NO_DOWNGRADE_OR_REPLACEMENT", "REVIEW_CURRENT_RELEASE")
    # Preserve an unresolved attempt. Only positive complete readback of the
    # exact pair can reconcile it without a second stop/start or a rollback.
    if (env["journal"] == "unresolved" or len(identities) == 1
            or identities == [expected, expected]
            or (len(identities) == 2 and identities[0] != identities[1])
            or obs["schedulers"] != len(identities) // 2):
        return decision("unknown", "HOSTED_ACTIVATION_UNCERTAIN", "REOBSERVE_SAME_DEPLOYMENT")
    if obs["queue"] != "clear":
        return decision("blocked", "HOSTED_QUEUE_NOT_QUIESCENT", "REOBSERVE_EXISTING_CLAIMS")
    if env["installed"] is None:
        return decision("ready", "HOSTED_INSTALL_REQUIRED", "VERIFY_AND_USE_EXISTING_INSTALLER")
    if obs["legacyServices"]:
        return decision("blocked", "HOSTED_LEGACY_ACTIVE", "STOP_LEGACY_WITH_EXISTING_SUPERVISOR")
    return decision("ready", "HOSTED_ACTIVATION_READY", "HAND_OFF_TO_EXISTING_SUPERVISOR")


def assess_hosted_rehearsal(profile):
    # No live mode. Synthetic profiles are not deployment approvals, trusted
    # origins, service receipts, database reads, or evidence of a model call.
    require(fields(profile, "schema", "evidence", "release", "stage", "production", "acceptance", "configuration")
            and profile["schema"] == HOSTED_PROFILE and profile["evidence"] == "synthetic",
            "HOSTED_REHEARSAL_REQUIRES_SYNTHETIC_PROFILE")
    release = profile["release"]
    require(fields(release, "tag", "asset", "checksumAsset", "identity")
            and release_identity(release["identity"])
            and release["tag"] == "v"+release["identity"]["version"]
            and release["asset"] == "fundlix-linux-x64.tar.gz"
            and release["checksumAsset"] == "SHA256SUMS", "HOSTED_OFFICIAL_ASSET_IDENTITY_REQUIRED")
    require(all(environment_profile(profile[name]) for name in ("stage", "production")),
            "HOSTED_ENVIRONMENT_PROFILE_INVALID")
    registration = profile["configuration"]
    require(fields(registration, "policy", "inventory")
            and fields(registration["policy"], "stage", "production")
            and fields(registration["inventory"], "stage", "production")
            and all(valid_config_policy(value) for value in registration["policy"].values()),
            "HOSTED_CONFIG_PREFLIGHT_POLICY_REQUIRED")
    policy, inventory = registration["policy"], registration["inventory"]
    stage, prod = (profile[name] for name in ("stage", "production"))
    if stage["binding"] is not None and prod["binding"] is not None:
        require(all(stage["binding"][key] != prod["binding"][key]
                    for key in ("configuration", "project", "database")),
                "HOSTED_ENVIRONMENTS_NOT_ISOLATED")
    expected = release["identity"]
    diagnostics = {name: configuration_diagnostics(name, profile[name], expected, policy[name], inventory[name])
                   for name in ("stage", "production")}
    st = assess_hosted_environment("stage", stage, expected, policy["stage"], diagnostics["stage"])
    proof = profile["acceptance"]
    accepted = st["state"] == "applied" and (
        fields(proof, "environment", "identity", "configuration", "project", "database", "activation",
               "login", "model", "tool", "data", "schedule", "testEmails")
        and proof["environment"] == "stage" and proof["identity"] == expected
        and proof["configuration"] == stage["binding"]["configuration"]
        and proof["project"] == stage["binding"]["project"]
        and proof["database"] == stage["binding"]["database"]
        and proof["activation"] == stage["observation"]["activation"]
        and proof["login"] == "authenticated-account"
        and proof["model"] == "native-original"
        and proof["tool"] == proof["data"] == "observed-return"
        and proof["schedule"] == "completed-without-mail"
        and type(proof["testEmails"]) is int and proof["testEmails"] == 0)
    if st["state"] == "applied" and not accepted:
        st.update(state="blocked", code="HOSTED_STAGE_ACCEPTANCE_REQUIRED",
                  next="VERIFY_LOGIN_MODEL_TOOL_DATA_AND_NO_MAIL_SCHEDULE")
    if accepted or diagnostics["production"]:
        production = assess_hosted_environment("production", prod, expected, policy["production"], diagnostics["production"])
    else:
        production = {"environment": "production", "state": "blocked", "code": "HOSTED_STAGE_NOT_ACCEPTED",
                      "next": "WAIT_FOR_EXACT_STAGE_ACCEPTANCE", "expected": st["expected"],
                      "actual": {"web": None, "worker": None}}
    return {"schema": HOSTED_PROFILE, "evidence": "synthetic", "willMutate": False,
            "stageAccepted": accepted, "configurationDiagnostics": diagnostics, "stage": st, "production": production}


def strict_fields(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "HOSTED_REHEARSAL_DUPLICATE_FIELD")
        result[key] = value
    return result


def read_hosted_profile(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as profile:
        info = os.fstat(profile.fileno())
        require(stat.S_ISREG(info.st_mode), "HOSTED_REHEARSAL_PROFILE_NOT_REGULAR")
        require(info.st_size <= 65536, "HOSTED_REHEARSAL_PROFILE_TOO_LARGE")
        content = profile.read(65537)
    require(len(content) <= 65536, "HOSTED_REHEARSAL_PROFILE_TOO_LARGE")
    return json.loads(content, object_pairs_hook=strict_fields)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("previous", "candidate"):
        parser.add_argument("--" + name, nargs=4,
                            metavar=("ARCHIVE", "COMMIT", "TREE", "SHA256"))
    parser.add_argument("--hosted-profile", type=Path,
                        help="assess a synthetic hosted deployment profile; never modify any service")
    args = parser.parse_args()
    try:
        if args.hosted_profile is not None:
            require(args.previous is None and args.candidate is None, "HOSTED_REHEARSAL_ARGUMENTS")
            print(json.dumps(assess_hosted_rehearsal(read_hosted_profile(args.hosted_profile)), sort_keys=True))
        else:
            require(args.previous is not None and args.candidate is not None, "REHEARSAL_REQUIRES_BOTH_RELEASES")
            require(sys.version_info >= (3, 12), "Python 3.12 or later required")
            with tempfile.TemporaryDirectory(prefix="open-etf-recovery-") as directory:
                print(json.dumps(rehearse(Path(directory), args.previous, args.candidate), sort_keys=True))
    except (RehearsalError, OSError, ValueError, RecursionError, tarfile.TarError, subprocess.SubprocessError) as error:
        # No process output, run paths or environment values are published by the harness.
        sys.exit(str(error) if isinstance(error, RehearsalError) else type(error).__name__)
