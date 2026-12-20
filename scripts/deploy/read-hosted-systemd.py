#!/usr/bin/env python3
"""Read registered Linux systemd Web/Worker identity without service or DB writes."""

import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys


SCHEMA = "fundlix-hosted-systemd-readback@1"
REGISTRATION = "fundlix-hosted-systemd-registration@1"
INSTALLED_RELEASE = "fundlix-installed-release@1"
VERSION = re.compile(r"(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}")
UNIT = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.@-]{0,125}\.service")
CGROUP = re.compile(r"(?:/[A-Za-z0-9_.@-]+){1,32}")
HEX = {n: re.compile(r"[a-f0-9]{"+str(n)+r"}") for n in (40, 64)}
PROPERTIES = ("Id", "LoadState", "ActiveState", "SubState", "UnitFileState", "MainPID", "ControlGroup")
ENTRIES = {"web": "dist/src/account-cli.mjs", "worker": "dist/src/gui-cli.mjs"}
RECEIPT = re.compile(
    r"version=([0-9.]+)\ncommit=([a-f0-9]{40})\ntree=([a-f0-9]{40})\n"
    r"node=[0-9.]+\nnpm=[0-9.]+\nplatform=linux/x64\nlock_sha256=([a-f0-9]{64})\n"
)


class Block(Exception):
    pass


def need(condition, code):
    if not condition:
        raise Block(code)


def keys(obj, *expected):
    return type(obj) is dict and set(obj) == set(expected)


def matches(pattern, value):
    return type(value) is str and pattern.fullmatch(value) is not None


def unique_fields(pairs):
    obj = {}
    for key, value in pairs:
        need(key not in obj, "REGISTRATION_DUPLICATE_FIELD")
        obj[key] = value
    return obj


def canonical(value):
    need(isinstance(value, (str, Path)), "REGISTERED_PATH_INVALID")
    path = Path(value)
    need(path.is_absolute() and path.resolve(strict=True) == path, "REGISTERED_PATH_INVALID")
    return path


def bounded(path, limit, registration=False):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as f:
        info = os.fstat(f.fileno())
        need(stat.S_ISREG(info.st_mode) and info.st_size <= limit, "READBACK_FILE_UNSAFE")
        if registration:
            need(info.st_uid in (0, os.geteuid()) and stat.S_IMODE(info.st_mode) == 0o600,
                 "REGISTRATION_PERMISSIONS_UNSAFE")
        data = f.read(limit + 1)
    need(len(data) <= limit, "READBACK_FILE_UNSAFE")
    return data


def installed_identity(value):
    return (keys(value, "schema", "version", "commit", "tree", "archiveSha256")
            and value["schema"] == INSTALLED_RELEASE
            and matches(VERSION, value["version"])
            and all(matches(HEX[40], value[k]) for k in ("commit", "tree"))
            and matches(HEX[64], value["archiveSha256"]))


def read_registration(path):
    value = json.loads(bounded(canonical(path), 16384, registration=True), object_pairs_hook=unique_fields)
    need(keys(value, "schema", "environment", "manager", "packageRoot", "node", "identity",
              "receiptSha256", "launcherSha256", "units")
         and value["schema"] == REGISTRATION
         and value["environment"] in ("stage", "production")
         and value["manager"] in ("system", "user")
         and installed_identity(value["identity"])
         and all(matches(HEX[64], value[k]) for k in ("receiptSha256", "launcherSha256"))
         and keys(value["units"], "web", "worker"), "REGISTRATION_INVALID")
    units = value["units"]
    for role in ENTRIES:
        item = units[role]
        need(keys(item, "name", "uid", "entrySha256") and matches(UNIT, item["name"])
             and type(item["uid"]) is int and 0 < item["uid"] < 2**32 - 1
             and matches(HEX[64], item["entrySha256"]), "REGISTERED_UNIT_INVALID")
    need(units["web"]["name"] != units["worker"]["name"], "REGISTERED_UNITS_NOT_DISTINCT")
    root = canonical(value["packageRoot"])
    node = canonical(value["node"])
    need(root.is_dir() and root.name == "v"+value["identity"]["version"] and node.is_file(),
         "REGISTERED_PACKAGE_LAYOUT_INVALID")
    return {**value, "packageRoot": root, "node": node}


def read_unit(manager, unit, runner=subprocess.run):
    need(manager in ("system", "user") and matches(UNIT, unit), "REGISTERED_UNIT_INVALID")
    options = ["/usr/bin/systemctl", "--no-pager", "--no-ask-password"]
    env = {"PATH": "/usr/bin:/bin", "LC_ALL": "C"}
    if manager == "user":
        # Scope strictly to the invoker's existing user bus, never an event or
        # inherited remote/system bus address.
        runtime = "/run/user/"+str(os.geteuid())
        env.update(XDG_RUNTIME_DIR=runtime, DBUS_SESSION_BUS_ADDRESS="unix:path="+runtime+"/bus")
        options.append("--user")
    args = options + ["show", "--all", "--property="+",".join(PROPERTIES), "--", unit]
    try:
        r = runner(args, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                   stderr=subprocess.DEVNULL, timeout=3, check=False)
    except subprocess.TimeoutExpired:
        raise Block("SYSTEMD_READBACK_TIMED_OUT") from None
    need(r.returncode == 0 and len(r.stdout) <= 8192, "SYSTEMD_READBACK_UNAVAILABLE")
    records = {}
    for line in r.stdout.decode("ascii").splitlines():
        k, sep, v = line.partition("=")
        need(sep and k in PROPERTIES and k not in records, "SYSTEMD_READBACK_INVALID")
        records[k] = v
    need(set(records) == set(PROPERTIES) and records["Id"] == unit, "SYSTEMD_READBACK_INVALID")
    return records


def digest(path, limit):
    return hashlib.sha256(bounded(canonical(path), limit)).hexdigest()


def read_receipt(cfg, role):
    # Installation registration comes from the existing --release-info --json
    # verifier and exact official archive. Recheck its registered bytes here;
    # never execute code from the running process's package while observing it.
    root = cfg["packageRoot"]
    expected = cfg["identity"]
    receipt = bounded(canonical(root/"release.receipt"), 4096)
    fields = RECEIPT.fullmatch(receipt.decode("ascii"))
    need(digest(root/"bin/fundlix", 16384) == cfg["launcherSha256"]
         and hashlib.sha256(receipt).hexdigest() == cfg["receiptSha256"]
         and fields is not None and fields.groups()[:3] == tuple(expected[k] for k in ("version", "commit", "tree"))
         and fields[4] == digest(root/"package-lock.json", 2*1024**2)
         and bounded(canonical(root/"install.sha256"), 256)
         == (expected["archiveSha256"]+"  fundlix-linux-x64.tar.gz\n").encode("ascii")
         and digest(root/ENTRIES[role], 2*1024**2) == cfg["units"][role]["entrySha256"],
         "REGISTERED_RELEASE_BYTES_MISMATCH")
    return {"version": expected["version"], "archiveSha256": expected["archiveSha256"]}


def start_ticks(proc, pid):
    raw = bounded(proc/"stat", 8192)
    end = raw.rfind(b") ")
    fields = raw[end+2:].split()
    need(raw.startswith(str(pid).encode()+b" (") and end >= 0 and len(fields) >= 20
         and fields[0] not in (b"X", b"x", b"Z") and fields[19].isdigit(),
         "PROCESS_IDENTITY_UNAVAILABLE")
    return fields[19]


def uid_matches(proc, uid):
    rows = [row[4:].split() for row in bounded(proc/"status", 32768).splitlines() if row.startswith(b"Uid:")]
    return rows == [[str(uid).encode()]*4]


def entry_matches(proc, root, role, node):
    # Inspect the minimum needed process arguments locally. Never expose argv
    # or read /proc/.../environ; configuration values remain unused.
    raw = bounded(proc/"cmdline", 16384)
    if not raw.endswith(b"\0"):
        return False
    parts = raw[:-1].split(b"\0")
    if len(parts) < 2 or not all(parts):
        return False
    entry = os.fsencode(ENTRIES[role])
    if parts[1] not in (entry, b"./"+entry, os.fsencode(root/ENTRIES[role])):
        return False
    if Path(os.readlink(proc/"exe")) != node:
        return False
    args = parts[2:]
    if role == "web":
        return len(args) == 3 and args[:2] == [b"serve", b"--config"] and not args[2].startswith(b"--")
    allowed = {b"--project", b"--live-config", b"--role", b"--existing-project-id"}
    flags = args[::2]
    return (len(args) == 2*len(allowed) and set(flags) == allowed
            and not any(v.startswith(b"--") for v in args[1::2])
            and dict(zip(flags, args[1::2]))[b"--role"] == b"scheduled-worker")


def role_snapshot(cfg, role, query=read_unit, proc_root=Path("/proc")):
    identity, enabled = None, None
    binding = cfg["units"][role]
    try:
        unit = query(cfg["manager"], binding["name"])
        enabled = {"enabled": True, "enabled-runtime": True, "disabled": False,
                   "masked": False, "masked-runtime": False}.get(unit["UnitFileState"])
        need(unit["LoadState"] == "loaded", "SYSTEMD_UNIT_NOT_LOADED")
        pid_text = unit["MainPID"]
        if pid_text == "0" and (unit["ActiveState"], unit["SubState"]) in (
                ("inactive", "dead"), ("failed", "failed")):
            need(query(cfg["manager"], binding["name"]) == unit, "SYSTEMD_UNIT_CHANGED")
            return {"state": "stopped", "enabled": enabled, "identity": None, "code": "UNIT_NOT_RUNNING"}
        need(unit["ActiveState"] == "active" and unit["SubState"] == "running"
             and re.fullmatch(r"[1-9][0-9]{0,9}", pid_text), "SYSTEMD_UNIT_TRANSITIONAL")
        group = unit["ControlGroup"]
        need(matches(CGROUP, group) and group.endswith("/"+binding["name"]), "SYSTEMD_CGROUP_INVALID")
        pid = int(pid_text)
        proc = proc_root/pid_text
        ticks = start_ticks(proc, pid)
        root = cfg["packageRoot"]
        def same_process():
            need(bounded(proc/"cgroup", 16384).splitlines() == [b"0::"+group.encode()]
                 and uid_matches(proc, binding["uid"]), "PROCESS_CGROUP_OR_UID_MISMATCH")
            need(Path(os.readlink(proc/"cwd")) == root, "PROCESS_PACKAGE_ROOT_MISMATCH")
            need(entry_matches(proc, root, role, cfg["node"]), "PROCESS_ROLE_ENTRY_MISMATCH")
        same_process()
        observed = read_receipt(cfg, role)
        need(query(cfg["manager"], binding["name"]) == unit and start_ticks(proc, pid) == ticks,
             "PROCESS_OR_UNIT_CHANGED")
        same_process()
        identity = observed
        state, code = "running", "RUNNING_REGISTERED_PACKAGE"
    except Block as e:
        state, code = "unknown", str(e)
        if code in ("PROCESS_OR_UNIT_CHANGED", "SYSTEMD_UNIT_CHANGED"):
            enabled = None
    except (OSError, UnicodeError, KeyError, ValueError, subprocess.SubprocessError):
        state, code = "unknown", "PROCESS_OR_UNIT_READBACK_UNAVAILABLE"
    return {"state": state, "enabled": enabled, "identity": identity, "code": code}


def snapshot(cfg, query=read_unit, proc_root=Path("/proc")):
    result = {role: role_snapshot(cfg, role, query, proc_root) for role in ENTRIES}
    # Process readback cannot establish scheduler leadership, queue state,
    # provider access or application health. Nothing here can authorize rollout.
    return {"schema": SCHEMA, "environment": cfg["environment"], "readOnly": True,
            "state": "partial" if any(row["state"] == "unknown" for row in result.values()) else "observed",
            "schedulerLease": "unknown", **result}


def main(argv):
    try:
        need(sys.platform == "linux" and len(argv) == 1, "LINUX_REGISTRATION_REQUIRED")
        result = snapshot(read_registration(Path(argv[0])))
    except (Block, OSError, ValueError, RecursionError, UnicodeError, RuntimeError) as e:
        print(json.dumps({"schema": SCHEMA, "readOnly": True, "state": "unknown",
                          "schedulerLease": "unknown", "code": str(e) if isinstance(e, Block)
                          else "REGISTRATION_UNAVAILABLE"}, separators=(",", ":")))
        return 2
    print(json.dumps(result, separators=(",", ":")))
    return 0 if result["state"] == "observed" else 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
