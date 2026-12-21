#!/usr/bin/env python3
"""Check exact release inputs in CI without importing or invoking the Stage runner."""
import argparse
import gzip
import io
import json
import pathlib
import tarfile
import warnings
import zipfile
import zlib

import release_doctor as doctor

MAX_TAR_BYTES = 512 * 1024 * 1024
MAX_RECEIPT_BYTES = 4096


class BoundedTar:
    def __init__(self, stream):
        self.stream = stream
        self.remaining = MAX_TAR_BYTES

    def read(self, size):
        data = self.stream.read(min(size, self.remaining + 1))
        doctor.need(len(data) <= self.remaining, "TAR_EXPANSION_LIMIT")
        self.remaining -= len(data)
        return data


def read_receipt(tar_bytes):
    raw = None
    with gzip.GzipFile(fileobj=io.BytesIO(tar_bytes)) as gzip_stream:
        with tarfile.open(fileobj=BoundedTar(gzip_stream), mode="r|") as archive:
            for member in archive:
                if pathlib.PurePosixPath(member.name).name != "release.receipt":
                    continue
                doctor.need(
                    raw is None and member.name in ("release.receipt", "./release.receipt")
                    and member.isfile() and member.size <= MAX_RECEIPT_BYTES,
                    "INVALID_RELEASE_RECEIPT_MEMBER",
                )
                with archive.extractfile(member) as receipt:
                    raw = receipt.read(MAX_RECEIPT_BYTES + 1)
    doctor.need(raw is not None and len(raw) <= MAX_RECEIPT_BYTES, "MISSING_RELEASE_RECEIPT")
    fields = {}
    for line in raw.decode("ascii").splitlines():
        key, sep, value = line.partition("=")
        doctor.need(key and sep and key not in fields and value, "INVALID_RELEASE_RECEIPT")
        fields[key] = value
    return raw, fields


def rehearse(bundle_path, root, expected_candidate, expected_archive, expected_plan):
    doctor.need(
        doctor.oid(expected_candidate) and doctor.digest(expected_archive) and doctor.digest(expected_plan),
        "INVALID_EXPECTED_BINDING",
    )
    doctor.need(root.is_dir() and not root.is_symlink(), "INVALID_EVIDENCE_DIRECTORY")
    # Use the established bounded, no-symlink reader for both the bundle and the archive.
    bundle = doctor.loadj(doctor.filebytes(root, bundle_path, "bundle.json", 2 * 1024 * 1024))
    doctor.need(
        isinstance(bundle, dict) and set(bundle) == {
            "schema", "candidate", "ci", "artifact", "files", "coldInstall"
        },
        "NOT_A_CANDIDATE_ONLY_BUNDLE",
    )
    doctor.need(
        bundle["candidate"]["sha"] == expected_candidate
        and bundle["artifact"]["zipSha256"] == expected_archive
        and bundle["files"]["plan"]["sha256"] == expected_plan,
        "EXPECTED_BINDING_MISMATCH",
    )
    checked = doctor.check(bundle, root)
    doctor.need(
        checked["state"] == "WAIT_STAGE" and checked["blocker"] == "NO_AUTHENTICATED_STAGE_BINDING",
        "UNEXPECTED_REHEARSAL_STATE",
    )
    tar_file = bundle["files"]["tar"]
    tar_bytes = doctor.filebytes(root, tar_file["path"], "fundlix-linux-x64.tar.gz", 128 * 1024 * 1024)
    binding = checked["binding"]
    doctor.need(doctor.sha(tar_bytes) == binding["tarSha256"], "ARTIFACT_HASH_MISMATCH")
    receipt, fields = read_receipt(tar_bytes)
    doctor.need(
        (fields.get("version"), fields.get("commit"), fields.get("tree"), fields.get("platform"))
        == (binding["version"], binding["sha"], binding["tree"], "linux/x64"),
        "RELEASE_RECEIPT_MISMATCH",
    )
    return {
        "binding": binding,
        "releaseReceiptSha256": doctor.sha(receipt),
        # The shared checker already required and matched exactly these groups.
        "freeze": {"fixed": 3, "seeded": 3, "change": 4},
    }


class PublicArgumentParser(argparse.ArgumentParser):
    def error(self, _message):
        raise doctor.Stop("INVALID_ARGUMENTS")


def main(argv=None):
    parser = PublicArgumentParser(description=__doc__)
    parser.add_argument("--evidence-dir", required=True, type=pathlib.Path)
    parser.add_argument("--bundle", default="bundle.json", help="relative bundle.json path within evidence dir")
    parser.add_argument("--candidate-sha", required=True)
    parser.add_argument("--actions-zip-sha256", required=True)
    parser.add_argument("--frozen-plan-sha256", required=True)
    output = {
        "schema": "fundlix-ci-offline-rehearsal@1",
        "state": "BLOCKED",
        "checks": {"passed": 0, "failed": 1},
        "liveCounts": {"sent": None, "originals": None, "qualified": None},
        "willDispatch": False,
        "releaseAuthorized": False,
    }
    try:
        args = parser.parse_args(argv)
        # zipfile can warn with an unvalidated archive member name.
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            output.update(rehearse(
                args.bundle, args.evidence_dir, args.candidate_sha,
                args.actions_zip_sha256, args.frozen_plan_sha256,
            ))
        output.update(state="REHEARSED", checks={"passed": 1, "failed": 0}, blocker=None)
    except doctor.Stop as error:
        output["blocker"] = str(error)
    except (KeyError, TypeError, ValueError, AttributeError, OSError, EOFError, OverflowError,
            RuntimeError, IndexError, zipfile.BadZipFile, tarfile.TarError, zlib.error):
        output["blocker"] = "INVALID_OR_MISSING_EVIDENCE"
    print(json.dumps(output, ensure_ascii=False, separators=(",", ":"), sort_keys=True))
    return 0 if output["state"] == "REHEARSED" else 2


if __name__ == "__main__":
    raise SystemExit(main())
