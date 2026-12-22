"""Check one synthetic start receipt. This never authenticates or starts a host."""

import hashlib
import json
import re
import sys
import time


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def unique(pairs):
    result = dict(pairs)
    require(len(pairs) == len(result), "duplicate-key")
    return result


def read(path):
    with open(path, "rb") as stream:
        data = stream.read(8193)
    require(len(data) <= 8192, "too-large")
    return json.loads(data.decode("utf-8"), object_pairs_hook=unique)


def fields(obj, keys):
    require(type(obj) is dict and set(obj) == set(keys.split()), "schema")


def digest(value):
    return isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value)


def verify(request, receipt, approved, now):
    fields(request, "environment issue nonce created")
    fields(receipt, "environment issue nonceHash observed web worker leases started result")
    env = request["environment"]
    require(env in ("stage", "production") and receipt["environment"] == env, "environment")
    issue = request["issue"]
    require(type(issue) is int and issue > 0 and type(receipt["issue"]) is int
            and receipt["issue"] == issue, "issue")
    nonce = request["nonce"]
    require(digest(nonce) and receipt["nonceHash"] == hashlib.sha256(
        nonce.encode("ascii")).hexdigest(), "challenge")
    created, observed = request["created"], receipt["observed"]
    require(type(created) is int and type(observed) is int
            and 0 < created <= observed <= now <= created + 900, "window")
    require(digest(approved), "approval")
    for name in ("web", "worker"):
        role = receipt[name]
        fields(role, "version sha256 ready")
        require(role["ready"] is True, "readiness")
        require(role["sha256"] == approved, "artifact")
        require(isinstance(role["version"], str) and re.fullmatch(
            r"[0-9]+\.[0-9]+\.[0-9]+", role["version"]), "version")
    require(receipt["web"]["version"] == receipt["worker"]["version"], "version")
    require(type(receipt["leases"]) is int and receipt["leases"] == 1, "lease")
    roles = receipt["started"]
    require(roles in ([], ["web"], ["worker"], ["web", "worker"]), "roles")
    result = "started" if roles else "already-running"
    require(receipt["result"] == result, "result")
    return result


def main(args):
    if len(args) != 3:
        print("usage: verify.py REQUEST.json RECEIPT.json APPROVED_SHA256", file=sys.stderr)
        return 2
    try:
        request, receipt = read(args[0]), read(args[1])
        print(verify(request, receipt, args[2], int(time.time())))
        return 0
    except (OSError, ValueError, RecursionError):
        # Do not echo paths, tokens, or input data. A mismatch is not a restart order.
        print("unconfirmed", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
