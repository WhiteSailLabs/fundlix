#!/usr/bin/env python3
"""Private host entry for formal Fundlix packages. No direct service or credential access."""

import argparse
import datetime as dt
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import stat
import subprocess
import tarfile
import tempfile
import sys
import urllib.error
import urllib.request

SCRIPT = Path(__file__).resolve()
CONTRACT = None


def load_contract():
    global CONTRACT
    if CONTRACT is None:
        spec = importlib.util.spec_from_file_location("deployment_contract", SCRIPT.with_name("rehearse-open-release.py"))
        CONTRACT = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(CONTRACT)
    return CONTRACT

REPO = "hpoenixf/fundlix"
ASSET = "fundlix-linux-x64.tar.gz"
SUMS = "SHA256SUMS"
ENVIRONMENTS = ("stage", "production")
SCHEMA = "fundlix-private-deployment@1"
APPLY_REGISTRATION = "fundlix-private-managed-deployment@1"
SNAPSHOT = "fundlix-private-deployment-snapshot@1"
REQUEST = "fundlix-private-deployment-request@1"
RELEASE_REQUEST = "fundlix-private-approved-release@1"
TS = "%Y-%m-%dT%H:%M:%SZ"
LIMIT = 256 * 1024
ASSET_LIMIT = 128 * 1024 * 1024


class Stop(Exception):
    pass


def need(ok, code):
    if not ok:
        raise Stop(code)


def strict(data):
    def pairs(items):
        result = dict(items)
        need(len(result) == len(items), "DUPLICATE_JSON_FIELD")
        return result
    return json.loads(data, object_pairs_hook=pairs)


def json_bytes(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode()


def read_secure(path, *, registration=True, root_owned=False):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
        info = os.fstat(f.fileno())
        need(stat.S_ISREG(info.st_mode) and info.st_size <= LIMIT
             and (not registration or (info.st_uid in (0, os.geteuid()) and stat.S_IMODE(info.st_mode) == 0o600))
             and (not root_owned or (info.st_uid == 0 and stat.S_IMODE(info.st_mode) in (0o640, 0o644))),
             "UNSAFE_PRIVATE_FILE")
        data = f.read(LIMIT + 1)
    need(len(data) <= LIMIT, "PRIVATE_RESPONSE_TOO_LARGE")
    return strict(data)


def fixed_path(raw, *, directory=False, root_owned=False, root_ancestors=None):
    p = Path(raw)
    need(p.is_absolute() and p.resolve(strict=True) == p, "UNSAFE_REGISTERED_PATH")
    info = p.stat()
    owners = (0,) if root_owned else (0, os.geteuid())
    ancestors = (0,) if (root_owned if root_ancestors is None else root_ancestors) else (0, os.geteuid())
    need(info.st_uid in owners and not info.st_mode & 0o022
         and (stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)),
         "UNSAFE_REGISTERED_PATH")
    # Disallow replacement via a writable ancestor. Trust root and the supervisor user only.
    for parent in p.parents:
        info = parent.stat()
        need(info.st_uid in ancestors and not info.st_mode & 0o022, "UNSAFE_REGISTERED_PATH")
    return p


def approved_release(path, *, trust=False):
    data = read_secure(fixed_path(Path(path).absolute(), root_owned=trust), registration=not trust, root_owned=trust)
    need(CONTRACT.fields(data, "schema", "tag", "tagCommit", "identity")
         and data["schema"] == RELEASE_REQUEST and CONTRACT.release_identity(data["identity"])
         and data["tag"] == "v" + data["identity"]["version"]
         and CONTRACT.hex_value(data["tagCommit"], 40), "STABLE_EXACT_VERSION_REQUIRED")
    return {k: data[k] for k in ("tag", "tagCommit", "identity")}


def managed_release(version, env, *, script=SCRIPT):
    # Apply accepts no caller-selected config, request path, digest, supervisor or
    # environment binding. System installation chooses the path; the root-owned
    # sibling files are the fixed registration for that installation.
    need(sys.flags.isolated and os.geteuid() != 0, "USE_ISOLATED_MANAGED_DEPLOYMENT_IDENTITY")
    script = fixed_path(script, root_owned=True)
    fixed_path(script.with_name("rehearse-open-release.py"), root_owned=True)
    path = fixed_path(script.with_name("apply-registration.json"), root_owned=True)
    load_contract()
    need(isinstance(version, str) and version.startswith("v")
         and CONTRACT.re.fullmatch(CONTRACT.STABLE_VERSION, version[1:]) is not None,
         "STABLE_EXACT_VERSION_REQUIRED")
    cfg = read_secure(path, registration=False, root_owned=True)
    need(CONTRACT.fields(cfg, "schema", "environment", "requesterUid", "controlDir",
                         "approvedDir", "supervisor", "installer")
         and cfg["schema"] == APPLY_REGISTRATION and cfg["environment"] in ENVIRONMENTS
         and type(cfg["requesterUid"]) is int and cfg["requesterUid"] > 0, "REGISTRATION_INVALID")
    need(cfg["environment"] == env and cfg["requesterUid"] == os.geteuid(), "MANAGED_ENVIRONMENT_NOT_AUTHORIZED")
    for name in ("supervisor", "installer"):
        item = cfg[name]
        need(CONTRACT.fields(item, "path", "sha256") and CONTRACT.hex_value(item["sha256"], 64),
             "REGISTRATION_INVALID")
        p = fixed_path(item["path"], root_owned=True)
        with p.open("rb") as src:
            need(hashlib.file_digest(src, "sha256").hexdigest() == item["sha256"], "REGISTERED_CODE_CHANGED")
        need(name != "supervisor" or os.access(p, os.X_OK), "SUPERVISOR_NOT_EXECUTABLE")
        cfg[name] = p
    cfg["controlDir"] = fixed_path(cfg["controlDir"], directory=True, root_ancestors=True)
    info = cfg["controlDir"].stat()
    need(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700, "UNSAFE_CONTROL_DIRECTORY")
    approved = fixed_path(cfg["approvedDir"], directory=True, root_owned=True)
    pins = approved_release(approved / (version + ".json"), trust=True)
    need(pins["tag"] == version, "REGISTERED_RELEASE_VERSION_MISMATCH")
    return cfg, pins

class ReleaseRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, url):
        import urllib.parse
        u = urllib.parse.urlsplit(url)
        need(u.scheme == "https" and u.netloc in ("github.com", "release-assets.githubusercontent.com",
             "objects.githubusercontent.com") and not u.fragment, "UNTRUSTED_RELEASE_REDIRECT")
        return super().redirect_request(req, fp, code, msg, headers, url)


class ApiNoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def public_stream(url, *, api=False):
    # Ignore machine proxy variables/auth. Never send API credentials to asset hosts.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), ApiNoRedirect() if api else ReleaseRedirect())
    headers = {"User-Agent": "Fundlix-private-deployment/1"}
    if api:
        headers["Accept"] = "application/vnd.github+json"
        token = os.environ.get("GITHUB_TOKEN")
        if token and url.startswith("https://api.github.com/repos/" + REPO + "/"):
            headers["Authorization"] = "Bearer " + token
    try:
        return opener.open(urllib.request.Request(url, headers=headers), timeout=20)
    except urllib.error.HTTPError as exc:
        if exc.code == 429 or (exc.code == 403 and
                (exc.headers.get("X-RateLimit-Remaining") == "0" or exc.headers.get("Retry-After")
                 or b"rate limit" in exc.read(4096).lower())):
            raise Stop("GITHUB_RATE_LIMITED") from None
        if exc.code in (401, 403):
            raise Stop("GITHUB_RELEASE_ACCESS_DENIED") from None
        raise


def api_json(path):
    with public_stream("https://api.github.com/repos/" + REPO + "/" + path, api=True) as f:
        body = f.read(LIMIT + 1)
    need(len(body) <= LIMIT, "GITHUB_RELEASE_METADATA_OVERSIZE")
    return strict(body)


def verify_release_metadata(pins, api=api_json):
    name = pins["tag"]
    release = api("releases/tags/" + name)
    need(release.get("tag_name") == name and release.get("draft") is False and release.get("prerelease") is False,
         "STABLE_FORMAL_RELEASE_REQUIRED")
    ref = api("git/ref/tags/" + name)
    need(ref.get("ref") == "refs/tags/" + name, "RELEASE_TAG_MISMATCH")
    obj = ref.get("object", {})
    if obj.get("type") == "tag":
        need(CONTRACT.hex_value(obj.get("sha"), 40), "RELEASE_TAG_MISMATCH")
        annotated = api("git/tags/" + obj["sha"])
        need(annotated.get("sha") == obj["sha"] and annotated.get("tag") == name, "RELEASE_TAG_MISMATCH")
        obj = annotated.get("object", {})
    need(obj.get("type") == "commit" and obj.get("sha") == pins["tagCommit"], "RELEASE_TAG_MISMATCH")
    files = release.get("assets", [])
    root = "https://github.com/" + REPO + "/releases/download/" + name + "/"
    sizes = {}
    for basename, cap in ((ASSET, ASSET_LIMIT), (SUMS, 4096)):
        hits = [asset for asset in files if asset.get("name") == basename]
        need(len(hits) == 1, "OFFICIAL_ASSET_MISSING_OR_DUPLICATE")
        a = hits[0]
        need(a.get("browser_download_url") == root + basename and a.get("state") == "uploaded"
             and type(a.get("size")) is int and 0 < a["size"] <= cap, "OFFICIAL_ASSET_INVALID")
        if basename == ASSET:
            need(a.get("digest") == "sha256:" + pins["identity"]["archiveSha256"], "OFFICIAL_ASSET_DIGEST_MISMATCH")
        sizes[basename] = a["size"]
    return root, sizes


def copy_public(url, size, target):
    with public_stream(url) as src, target.open("xb") as dst:
        while size:
            data = src.read(min(size, 65536))
            need(data, "OFFICIAL_ASSET_SIZE_MISMATCH")
            dst.write(data)
            size -= len(data)
        need(not src.read(1), "OFFICIAL_ASSET_SIZE_MISMATCH")


def call(argv, *, payload=None, cwd, timeout=45):
    # Any credential delivery belongs to the existing supervisor, never the launcher.
    # Log only fixed categories. Adapter output can contain credentials.
    env = {"PATH": os.defpath, "LANG": "C", "LC_ALL": "C", "TMPDIR": str(cwd)}
    with tempfile.TemporaryFile(dir=cwd) as sink, tempfile.TemporaryFile(dir=cwd) as errors:
        r = subprocess.run(argv, stdin=subprocess.DEVNULL if payload is None else None,
                           input=payload, stdout=sink, stderr=errors, env=env,
                           cwd=cwd, timeout=timeout, check=False)
        if r.returncode:
            errors.seek(0)
            diagnostic = errors.read(4096).lower()
            category = next((label for marker, label in (
                (b"permission denied", "permission"), (b"no such file", "missing-file"),
                (b"timed out", "timeout"), (b"connection refused", "connection-refused")
            ) if marker in diagnostic), "other" if diagnostic else "empty")
            print(f"Hosted subprocess failed (exit={r.returncode}, stderr={category})", file=sys.stderr)
        sink.seek(0)
        raw = sink.read(LIMIT + 1)
    need(len(raw) <= LIMIT, "PRIVATE_RESPONSE_TOO_LARGE")
    return r.returncode, raw


def verify_bundle(cfg, pins, work):
    try:
        root, sizes = verify_release_metadata(pins)
        for name, size in sizes.items():
            copy_public(root + name, size, work / name)
    except (OSError, urllib.error.URLError, ValueError, KeyError, TypeError):
        raise Stop("OFFICIAL_ASSETS_UNAVAILABLE") from None
    ident = pins["identity"]
    with (work / ASSET).open("rb") as f:
        need(hashlib.file_digest(f, "sha256").hexdigest() == ident["archiveSha256"], "OFFICIAL_ASSET_DIGEST_MISMATCH")
    need((work / SUMS).read_bytes() == (ident["archiveSha256"] + "  " + ASSET + "\n").encode(),
         "OFFICIAL_CHECKSUM_MISMATCH")
    rc, raw = call(["bash", str(cfg["installer"]), "--verify-only", "--version", pins["tag"],
                    "--from-local", str(work)], cwd=work)
    need(rc == 0 and raw == (f"Verified Fundlix {pins['tag']} linux/x64 SHA-256 {ident['archiveSha256']}\n").encode(),
         "OFFICIAL_INSTALLER_REJECTED")
    # Verify provenance in the exact already-hashed receipt without extracting the archive.
    with tarfile.open(work / ASSET, "r:gz") as archive:
        members = [x for x in archive if x.name == "release.receipt"]
        need(len(members) == 1 and members[0].isfile() and 0 < members[0].size <= 4096,
             "RELEASE_RECEIPT_INVALID")
        try:
            rows = [line.split("=", 1) for line in archive.extractfile(members[0]).read().decode("ascii").splitlines()]
            fields = dict(rows)
        except (UnicodeError, TypeError, ValueError, OSError):
            raise Stop("RELEASE_RECEIPT_INVALID") from None
        need(len(fields) == len(rows) and all(fields.get(k) == ident[k] for k in ("version", "commit", "tree")),
             "RELEASE_BUILD_IDENTITY_MISMATCH")


def age(value, now, limit):
    try:
        issued = dt.datetime.strptime(value, TS).replace(tzinfo=dt.timezone.utc)
        return issued.strftime(TS) == value and 0 <= (now - issued).total_seconds() <= limit
    except (TypeError, ValueError):
        return False


def assess(snapshot, normalized, now):
    need(CONTRACT.fields(snapshot, "schema", "generation", "observedAt", "stageAcceptedAt", "lease", "profile", "intent")
         and snapshot["schema"] == SNAPSHOT and CONTRACT.hex_value(snapshot["generation"], 64)
         and age(snapshot["observedAt"], now, 120) and CONTRACT.fields(snapshot["lease"], *ENVIRONMENTS)
         and all(x in ("single", "none", "unknown") for x in snapshot["lease"].values()),
         "HOSTED_SUPERVISOR_OBSERVATION_UNAVAILABLE")
    p = snapshot["profile"]
    need(isinstance(p, dict) and p.get("evidence") == "trusted-local-supervisor" and p.get("release") == normalized,
         "HOSTED_SUPERVISOR_RELEASE_MISMATCH")
    # Reuse the already-reviewed pure #654 rules; never consume an external synthetic profile as live.
    p = {**p, "evidence": "synthetic"}
    if snapshot["lease"]["stage"] != "single" or not age(snapshot["stageAcceptedAt"], now, 24 * 60 * 60):
        p["acceptance"] = None
    try:
        result = CONTRACT.assess_hosted_rehearsal(p)
    except (CONTRACT.RehearsalError, KeyError, TypeError, ValueError):
        raise Stop("HOSTED_OBSERVATION_SCHEMA_INVALID") from None
    safe = {"stageAccepted": result["stageAccepted"], "configurationDiagnostics": result["configurationDiagnostics"]}
    for e in ENVIRONMENTS:
        row = result[e]
        obs = p[e]["observation"]
        roles = (obs["web"], obs["worker"])
        state = row["state"]
        code = row["code"]
        # A PID snapshot or status line does not establish the Project-scoped PG lease.
        if state in ("applied", "ready") or code in ("HOSTED_LEGACY_ACTIVE", "HOSTED_STAGE_ACCEPTANCE_REQUIRED"):
            absent = roles == (None, None) and obs["schedulers"] == 0 and snapshot["lease"][e] == "none"
            active = all(x is not None for x in roles) and obs["schedulers"] == 1 and snapshot["lease"][e] == "single"
            if not (absent or active):
                state, code = "blocked", "HOSTED_LEASE_UNVERIFIED"
            elif code == "HOSTED_STAGE_ACCEPTANCE_REQUIRED":
                state = "awaiting-acceptance"
            elif code == "HOSTED_LEGACY_ACTIVE":
                # Only the registered supervisor may retire the legacy pair in its CAS.
                state = "ready"
        next_step = ("VERIFY_EXISTING_PROJECT_WORKER_LEASE" if code == "HOSTED_LEASE_UNVERIFIED" else row["next"])
        safe[e] = {"state": state, "code": code, "next": next_step, "expected": row["expected"], "actual": row["actual"]}
    return safe


def supervisor(cfg, op, request, work):
    timeout = 45 if op == "inspect" else 600
    rc, raw = call([str(cfg["supervisor"]), op], payload=json_bytes(request), cwd=work, timeout=timeout)
    need(rc == 0, "HOSTED_SUPERVISOR_INSPECT_FAILED" if op == "inspect" else "HOSTED_APPLY_RESULT_UNCONFIRMED")
    return strict(raw)


def valid_intent(record, env):
    return (CONTRACT.fields(record, "schema", "release", "tagCommit", "environment", "requestId", "state")
            and record["schema"] == SCHEMA and record["environment"] == env
            and CONTRACT.hex_value(record["requestId"], 64)
            and CONTRACT.hex_value(record["tagCommit"], 40)
            and record["state"] in ("pending", "observed"))


def nonstart_proof(snapshot, prior):
    proof = snapshot["intent"]
    # This positively recorded disposition is not inferred from an empty ledger.
    # Authenticated supervisor contract requires a durable rejection before any side effect.
    return (CONTRACT.fields(proof, "environment", "requestId", "release", "tagCommit", "state")
            and proof["state"] == "cas-rejected-before-effects"
            and all(proof[k] == prior[k] for k in ("environment", "requestId", "release", "tagCommit")))


def seal(journal, record):
    with tempfile.NamedTemporaryFile(dir=journal.parent, prefix=".deployment-", delete=False) as f:
        tmp = Path(f.name)
        try:
            f.write(json_bytes(record))
            f.flush()
            os.fsync(f.fileno())
            os.replace(tmp, journal)
            fd = os.open(journal.parent, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        finally:
            tmp.unlink(missing_ok=True)


def operate(cfg, pins, mode, env, *, now=lambda: dt.datetime.now(dt.timezone.utc),
            verify=verify_bundle, invoke=supervisor, out=lambda x: None):
    control = cfg["controlDir"]
    enter = env if mode == "apply" else "inspect"
    lock_file = control / (enter + ".lock")
    with os.fdopen(os.open(lock_file, os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_RDWR, 0o600), "rb") as lock:
        info = os.fstat(lock.fileno())
        need(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o600,
             "UNSAFE_DEPLOYMENT_LOCK")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Stop("DEPLOYMENT_ALREADY_RUNNING") from None
        with tempfile.TemporaryDirectory(prefix="verified-release-", dir=control) as tmp:
            work = Path(tmp)
            out({"phase": "official-package", "environment": env, "version": pins["identity"]["version"]})
            verify(cfg, pins, work)
            release = {"tag": pins["tag"], "asset": ASSET, "checksumAsset": SUMS, "identity": pins["identity"]}
            request = {"schema": REQUEST, "release": release, "tagCommit": pins["tagCommit"]}
            journal = control / (env + ".intent.json") if mode == "apply" else None
            prev = read_secure(journal) if journal is not None and os.path.lexists(journal) else None
            if prev is not None:
                need(valid_intent(prev, env), "DEPLOYMENT_INTENT_INVALID")
                if prev["state"] == "pending":
                    request["observeIntent"] = {"environment": env, "requestId": prev["requestId"]}
            out({"phase": "preflight", "environment": env, "version": pins["identity"]["version"]})
            snap = invoke(cfg, "inspect", request, work)
            health = assess(snap, release, now())
            if mode == "preflight":
                return {"phase": "preflight", "code": "NO_SERVICE_CHANGES", **health}
            state = health[env]["state"]
            if prev is not None:
                same = prev["release"] == release and prev["tagCommit"] == pins["tagCommit"]
                proven_active = state in ("applied", "awaiting-acceptance")
                if prev["state"] == "observed" and same and not proven_active:
                    return {"phase": "observe-only", "code": "PREVIOUS_DEPLOYMENT_CHANGED_REOBSERVE", **health}
                if prev["state"] == "pending":
                    if same and proven_active:
                        seal(journal, {**prev, "state": "observed"})
                    elif not (same and nonstart_proof(snap, prev)):
                        return {"phase": "observe-only", "code": "UNRESOLVED_PRIOR_DEPLOYMENT", **health}
            if state != "ready":
                return {"phase": "no-apply", "code": health[env]["code"], **health}
            record = {"schema": SCHEMA, "release": release, "tagCommit": pins["tagCommit"],
                      "environment": env, "requestId": secrets.token_hex(32), "state": "pending"}
            seal(journal, record)
            out({"phase": "apply", "environment": env, "version": pins["identity"]["version"]})
            # The trusted adapter must compare generation and candidate bytes atomically
            # under its own single-writer fence; no model or scheduler test is launched here.
            try:
                apply = {key: request[key] for key in ("schema", "release", "tagCommit")}
                invoke(cfg, "apply", {**apply, "environment": env, "generation": snap["generation"],
                                     "requestId": record["requestId"], "verifiedBundle": str(work)}, work)
            except (Stop, OSError, ValueError, subprocess.TimeoutExpired):
                out({"phase": "observe-only", "code": "HOSTED_APPLY_RESULT_UNCONFIRMED", "environment": env})
            out({"phase": "post-readback", "environment": env, "version": pins["identity"]["version"]})
            probe = {**request, "observeIntent": {"environment": env, "requestId": record["requestId"]}}
            try:
                readback = assess(invoke(cfg, "inspect", probe, work), release, now())
            except (Stop, OSError, ValueError, TypeError, KeyError, AttributeError, subprocess.TimeoutExpired):
                return {"phase": "observe-only", "code": "HOSTED_POST_READBACK_UNAVAILABLE",
                        "environment": env, "expected": health[env]["expected"],
                        "requestId": record["requestId"], "next": "REOBSERVE_SAME_DEPLOYMENT"}
            if readback[env]["state"] not in ("applied", "awaiting-acceptance"):
                return {"phase": "observe-only", "code": "HOSTED_APPLY_RESULT_UNCONFIRMED",
                        "requestId": record["requestId"], **readback}
            seal(journal, {**record, "state": "observed"})
            return {"phase": "readback", "code": readback[env]["code"], **readback}


class Parser(argparse.ArgumentParser):
    def error(self, _message):
        raise Stop("DEPLOYMENT_ARGUMENTS_INVALID")


def result_code(result, mode, environment=None):
    if mode == "preflight":
        return 0 if result["stage"]["state"] in ("ready", "applied", "awaiting-acceptance") else 2
    # Observe-only is never deploy success, even if another version looks healthy.
    return 0 if (result["phase"] in ("readback", "no-apply")
                 and result[environment]["state"] == "applied") else 3


def main(argv=None):
    os.umask(0o077)
    def show(row):
        print(json_bytes({"schema": SCHEMA, "time": dt.datetime.now(dt.timezone.utc).strftime(TS), **row}).decode().strip(),
              flush=True)
    try:
        p = Parser(description=__doc__)
        modes = p.add_subparsers(dest="mode", required=True, parser_class=Parser)
        fixture = modes.add_parser("preflight", help="read and assess a local synthetic fixture only")
        fixture.add_argument("--request", required=True)
        fixture.add_argument("--snapshot", required=True)
        apply = modes.add_parser("apply", help="run from a preinstalled managed environment only")
        apply.add_argument("--environment", required=True, choices=ENVIRONMENTS)
        apply.add_argument("--version", required=True)
        a = p.parse_args(argv)
        env = getattr(a, "environment", None)
        if a.mode == "preflight":
            load_contract()
            pins = approved_release(a.request)
            r = read_secure(fixed_path(Path(a.snapshot).absolute()))
            profile = r["profile"]
            need(isinstance(profile, dict) and profile.get("evidence") == "synthetic", "FIXTURE_PREFLIGHT_REQUIRES_SYNTHETIC_EVIDENCE")
            release = {"tag": pins["tag"], "asset": ASSET, "checksumAsset": SUMS, "identity": pins["identity"]}
            result = {"phase": "preflight", "code": "SYNTHETIC_PREVIEW_NO_MUTATION", "evidence": "fixture-only",
                      **assess({**r, "profile": {**profile, "evidence": "trusted-local-supervisor"}},
                               release, dt.datetime.now(dt.timezone.utc))}
        else:
            cfg, pins = managed_release(a.version, env)
            result = operate(cfg, pins, a.mode, env, out=show)
        show(result)
        return result_code(result, a.mode, env)
    except KeyboardInterrupt:
        show({"phase": "observe-only", "code": "DEPLOYMENT_INTERRUPTED_REOBSERVE"})
        return 3
    except Stop as ex:
        show({"phase": "blocked", "code": str(ex)})
        return 2
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.TimeoutExpired, tarfile.TarError):
        show({"phase": "blocked", "code": "DEPLOYMENT_INPUT_OR_OBSERVATION_UNAVAILABLE"})
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
