"""Verify the newest machine-readable publication from immutable Git objects."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import tempfile

from release_evidence import FILES, REF, RUN_NUMBER, SHA, packet, require

REPO = "/repos/WB-DevWorld/AccessLobby/git/"
MAX_TREE = 8 * 1024 * 1024
MAX_BLOB = 8 * 1024 * 1024


def github_read(route, *, limit=128 * 1024, raw=False):
    headers = {"Accept": "application/vnd.github.raw+json" if raw else "application/vnd.github+json",
               "User-Agent": "AccessLobby-release-continuity", "Accept-Encoding": "identity"}
    token = os.environ.get("GH_TOKEN")
    if token:
        headers["Authorization"] = "Bearer " + token
    connection = http.client.HTTPSConnection("api.github.com", timeout=15)
    try:
        connection.request("GET", REPO + route, headers=headers)
        response = connection.getresponse()
        if response.status == 404 and route.startswith("ref/"):
            raise ValueError("Evidence branch missing. The first machine-readable publication is pending.")
        require(response.status == 200, f"GitHub Git read failed (HTTP {response.status})")
        body = response.read(limit + 1)
        require(len(body) <= limit, "Git object exceeds rehearsal size budget")
        return body if raw else json.loads(body)
    finally:
        connection.close()


def oid(value):
    require(isinstance(value, str) and SHA.fullmatch(value), "Invalid Git object ID")
    return value


def newest(entries):
    """Select the latest numeric run/attempt before checking if its packet is complete."""
    runs = {}
    members = {}
    require(isinstance(entries, list) and len(entries) <= 50000, "Ledger tree exceeds rehearsal budget")
    for entry in entries:
        parts = entry["path"].split("/")
        require(1 <= len(parts) <= 4, "Unexpected machine-readable release layout")
        if len(parts) <= 3:
            require(entry["type"] == "tree" and entry["mode"] == "040000", "Invalid release directory")
        source = oid(parts[0])
        if len(parts) >= 2:
            require(RUN_NUMBER.fullmatch(parts[1]), "Invalid release run number")
            run = int(parts[1])
            stored_source, attempts = runs.setdefault(run, (source, set()))
            require(source == stored_source, "Run appears under two different sources")
        if len(parts) >= 3:
            require(RUN_NUMBER.fullmatch(parts[2]), "Invalid publisher attempt")
            attempt = int(parts[2])
            attempts.add(attempt)
        if len(parts) == 4:
            key = (run, attempt)
            files = members.setdefault(key, {})
            require(parts[3] not in files, "Duplicate file in release packet")
            files[parts[3]] = entry

    require(runs, "No machine-readable publication yet. Historical reports cannot satisfy this rehearsal.")
    run = max(runs)
    source, attempts = runs[run]
    require(attempts, f"Newest publisher run {run} has no attempt directory")
    attempt = max(attempts)
    files = members.get((run, attempt), {})
    require(files.keys() == FILES.keys(), f"Newest publisher run {run} attempt {attempt} has an incomplete packet")
    for entry in files.values():
        require(entry["type"] == "blob" and entry["mode"] == "100644" and type(entry["size"]) is int
                and 0 < entry["size"] <= MAX_BLOB, "Invalid release blob type or size")
        oid(entry["sha"])
    return source, str(run), str(attempt), files


def verify(read=github_read):
    ref = read("ref/" + REF.removeprefix("refs/"))
    require(ref["ref"] == REF and ref["object"]["type"] == "commit", "Wrong evidence ref")
    head = oid(ref["object"]["sha"])

    def commit_tree(sha):
        commit = read("commits/" + sha)
        require(commit["sha"] == sha, "Returned commit does not match requested SHA")
        return oid(commit["tree"]["sha"])

    def git_tree(sha, recursive=False):
        listing = read("trees/" + sha + ("?recursive=1" if recursive else ""), limit=MAX_TREE)
        require(listing["sha"] == sha and listing["truncated"] is False, "Incomplete ledger tree")
        return listing["tree"]

    root = git_tree(commit_tree(head))
    releases = [entry for entry in root if entry["path"] == "releases"]
    require(releases, "No machine-readable publication yet. Historical reports cannot satisfy this rehearsal.")
    require(len(releases) == 1 and releases[0]["type"] == "tree" and releases[0]["mode"] == "040000",
            "Invalid releases directory")
    listing = git_tree(oid(releases[0]["sha"]), recursive=True)
    source, run, attempt, files = newest(listing)
    source_tree = commit_tree(source)
    with tempfile.TemporaryDirectory() as directory:
        inputs = Path(directory)
        for name, entry in files.items():
            data = read("blobs/" + entry["sha"], raw=True, limit=entry["size"])
            require(len(data) == entry["size"]
                    and hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest() == entry["sha"],
                    "Release blob differs from its committed Git identity")
            target = inputs / FILES[name]
            target.parent.mkdir()
            target.write_bytes(data)
        prefix, _ = packet(inputs, source, source_tree, run, attempt)
    return f"https://github.com/WB-DevWorld/AccessLobby/tree/{head}/{prefix}"


if __name__ == "__main__":
    try:
        print("Verified retained release evidence:", verify())
    except (ValueError, KeyError, TypeError, http.client.HTTPException, OSError) as error:
        raise SystemExit(f"Release continuity rehearsal failed: {error}") from None
