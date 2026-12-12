"""Append the three source-bound publisher records to the dedicated evidence branch."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

REMOTE = "https://github.com/WB-DevWorld/AccessLobby.git"
REF = "refs/heads/delivery/published-evidence"
FILES = {
    "release-identity.json": "identity/release-identity.json",
    "audit-report.json": "audit/report.json",
    "fixture-report.json": "fixtures/report.json",
}
SHA = re.compile("[a-f0-9]{40}")
RUN_NUMBER = re.compile("[1-9][0-9]{0,15}")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def packet(inputs, source, tree, run_id, attempt):
    require(SHA.fullmatch(source) and SHA.fullmatch(tree), "Invalid source or tree")
    require(RUN_NUMBER.fullmatch(run_id) and RUN_NUMBER.fullmatch(attempt), "Invalid run or attempt")
    files = {}
    for name, relative in FILES.items():
        path = inputs / relative
        require(path.is_file() and not path.is_symlink() and path.stat().st_size <= 8 * 1024 * 1024,
                f"Invalid publisher file: {name}")
        files[name] = path.read_bytes()

    identity = json.loads(files["release-identity.json"])
    audit = json.loads(files["audit-report.json"])
    fixtures = json.loads(files["fixture-report.json"])
    require(identity["contract"] == "accesslobby.published-release-identity.v1"
            and identity["sourceSha"] == source and identity["sourceTree"] == tree
            and identity["auditPassed"] is True and identity["promotionAuthorized"] is False
            and identity["liveIamSelected"] is False, "Release identity does not match")
    require(hashlib.sha256(files["audit-report.json"]).hexdigest() == identity["auditReportSha256"]
            and audit["contract"] == "accesslobby.published-container-image-audit.v1"
            and audit["sourceCommit"] == source and audit["passed"] is True
            and audit["publication"]["repository"] == "WB-DevWorld/AccessLobby"
            and audit["publication"]["sourceSha"] == source, "Audit bytes or source do not match")
    audited_images = [
        {"role": row["role"], "reference": row["publishedReference"],
         "imageId": row["imageId"], "manifest": row["manifest"]}
        for row in audit["publishedImageMapping"]
    ]
    require(len({image["role"] for image in audited_images}) == len(audited_images) == 5
            and len(identity["images"]) == 5 and all(image in identity["images"] for image in audited_images),
            "Release image descriptors differ from the audited mapping")
    for record in (audit, identity):
        publisher = record["publication"]["appPublisher"]
        require(type(publisher["runId"]) is int and publisher["runId"] == int(run_id)
                and type(publisher["attempt"]) is int and publisher["attempt"] == int(attempt),
                "Publisher run or attempt does not match")
    require(fixtures["contract"] == "accesslobby.deployment-inspection-ci.v1"
            and fixtures["source"] == source and fixtures["tree"] == tree and fixtures["passed"] is True
            and fixtures["hostRolloutAccepted"] is False and fixtures["productionReady"] is False
            and fixtures["liveChanges"] is False, "Fixture report does not match")
    return f"releases/{source}/{run_id}/{attempt}", files


def append_packet(remote, prefix, files):
    """Use a temporary Git index only. No remote file is checked out or executed."""
    # Fetching can start Git's background maintenance, which may still be
    # writing a pack when the block ends. The remote readback is the evidence;
    # a leftover scratch file on the runner must not fail a verified release.
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
        def git(*args, data=None, check=True):
            # The hosted job supplies a short-lived GH_TOKEN through gh's helper.
            # Git never persists it in a remote URL, config file, log or commit.
            return subprocess.run(
                ["git", "-c", "maintenance.auto=false", "-c", "gc.auto=0", "-c", "fetch.writeCommitGraph=false",
                 "-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential",
                 "-c", "user.name=AccessLobby release publisher",
                 "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com", *args],
                cwd=directory, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                env={**os.environ, "GIT_TERMINAL_PROMPT": "0"}, check=check, timeout=35)

        git("init", "--bare", "--quiet")
        expected = {f"{prefix}/{name}": git("hash-object", "-w", "--stdin", data=raw).stdout.strip().decode()
                    for name, raw in files.items()}
        for attempt in range(6):
            parent = None
            head = git("ls-remote", "--exit-code", remote, REF, check=False)
            if head.returncode == 0:
                git("fetch", "--quiet", "--no-tags", "--depth=1", remote, REF)
                parent = git("rev-parse", "FETCH_HEAD").stdout.strip().decode()
                entries = git("ls-tree", "-rz", parent, "--", prefix).stdout
                if entries:
                    recorded = {}
                    for entry in entries.rstrip(b"\0").split(b"\0"):
                        mode, kind, key = entry.split(b" ", 2)
                        oid, path = key.split(b"\t", 1)
                        require(mode == b"100644" and kind == b"blob", "Unexpected ledger entry")
                        recorded[path.decode()] = oid.decode()
                    require(recorded == expected, "Existing release checkpoint differs; refusing to replace it")
                    return parent
                git("read-tree", parent)
            else:
                require(head.returncode == 2, "Evidence branch lookup failed")
                git("read-tree", "--empty")
            if attempt == 5:
                break  # Always perform a readback after the last permitted push.
            for path, oid in expected.items():
                git("update-index", "--add", "--cacheinfo", f"100644,{oid},{path}")
            tree = git("write-tree").stdout.strip().decode()
            parents = ("-p", parent) if parent else ()
            commit = git("commit-tree", tree, *parents, "-m", f"Retain {prefix}").stdout.strip().decode()
            # A competing fast-forward makes the push fail. The next iteration
            # reads the new parent and either verifies or appends this packet.
            git("push", "--quiet", remote, f"{commit}:{REF}", check=False)
        raise RuntimeError("Release evidence has no confirmed remote readback; rerun the publisher job")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs", type=Path, required=True)
    for name in ("source", "tree", "run-id", "attempt"):
        parser.add_argument("--" + name, required=True)
    args = parser.parse_args()
    prefix, files = packet(args.inputs, args.source, args.tree, args.run_id, args.attempt)
    head = append_packet(REMOTE, prefix, files)
    print(f"Evidence verified at https://github.com/WB-DevWorld/AccessLobby/tree/{head}/{prefix}")


if __name__ == "__main__":
    main()
