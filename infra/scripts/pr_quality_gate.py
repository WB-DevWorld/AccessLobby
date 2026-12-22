#!/usr/bin/env python3
"""Refuse a pull request whose experience quality gate is missing or half done.

Rules and wording: docs/ui/EXPERIENCE-AUDIT.md. Reads the live PR description,
so editing it and re-running the failed job is enough. Never prints the body.
"""
import json
import os
from pathlib import Path
import re
import sys
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
AUDIT = ROOT / "docs/ui/EXPERIENCE-AUDIT.md"
HEADING = "Experience and accessibility quality gate"
CHECKS = (*(f"Q{number:02}" for number in range(1, 11)), "Handoff")
RESULTS = ("Verified", "Failed", "Unknown", "N/A")
SEVERITIES = ("S1", "S2", "S3", "S4")
STATES = ("Open", "Accepted", "Fixed")
PLACEHOLDER = re.compile(r"(todo|tbd|tbc|none|n/?a|yes|no|ok|done|pass(ed)?|unknown|verified|failed|\W*)", re.I)
FINDING = re.compile(r"\bEA-\d{3,}\b")

# Paths whose changes a person can see. Route handlers and tests are not pages.
PERSON_FACING = re.compile(
    r"apps/web/(app/(?!.*route\.ts$)(?!(robots|sitemap)\.ts$)|components/|public/)"
    r"|design/|infra/keycloak/themes/"
    r"|integrations/wordpress/(assets/|blocks/|src/(Admin|Surfaces|Emergency)\.php$)")


def cells(line):
    return [cell.strip().replace(r"\|", "|") for cell in re.split(r"(?<!\\)\|", line.strip().strip("|"))]


def findings(text):
    """Return {id: (severity, state)}; raise ValueError on a malformed log."""
    found = {}
    for line in text.splitlines():
        if not re.match(r"\|\s*EA-", line):
            continue
        row = cells(line)
        if (len(row) != 7 or not FINDING.fullmatch(row[0]) or row[1] not in SEVERITIES
                or row[2] not in STATES or not all(row)):
            raise ValueError(f"malformed finding row: {row[0]}")
        if row[0] in found:
            raise ValueError(f"duplicate finding: {row[0]}")
        found[row[0]] = (row[1], row[2])
    return found


def thin(text):
    """True when a reason or evidence says nothing."""
    bare = FINDING.sub("", text).strip()
    return bool(PLACEHOLDER.fullmatch(bare)) or len(re.findall(r"\w", bare)) < 10


def section(body):
    text = re.sub(r"<!--.*?(-->|\Z)", "", body.replace("\r\n", "\n"), flags=re.S)
    parts = re.split(rf"^##[ \t]+{re.escape(HEADING)}[ \t]*$", text, flags=re.M | re.I)
    if len(parts) != 2:
        return None
    return re.split(r"^##?[ \t]", parts[1], maxsplit=1, flags=re.M)[0]


def field(text, name):
    match = re.search(rf"^[ \t]*{re.escape(name)}:[ \t]*(.*)$", text, flags=re.M | re.I)
    return match.group(1).strip().strip("*`_ ") if match else ""


def problems(body, files, log):
    """Return every reason the gate is incomplete, or an empty list."""
    text = section(body or "")
    if text is None:
        return [f'The description needs exactly one "## {HEADING}" section. Copy it from the PR template.']
    seen = sorted(path for path in files if PERSON_FACING.match(path))
    answer = field(text, "Person-facing change").lower()
    if answer not in ("yes", "no"):
        return ['Set "Person-facing change:" to yes or no.']
    if answer == "no":
        out = []
        if seen:
            out.append("Person-facing files changed, so the answer must be yes: " + ", ".join(seen[:5]))
        if thin(field(text, "Reason")):
            out.append('"Reason:" must say why nobody will see a difference.')
        return out

    rows, out = {}, []
    for line in text.splitlines():
        if not re.match(r"\s*\|\s*(Q\d+|Handoff)\s*\|", line):
            continue
        row = cells(line)
        if row[0] in rows:
            out.append(f"{row[0]} appears twice.")
        rows[row[0]] = row
    for check in CHECKS:
        row = rows.pop(check, None)
        if row is None:
            out.append(f"{check} is missing.")
            continue
        if len(row) != 4:
            out.append(f"{check} needs four columns.")
            continue
        result, evidence = row[2], row[3]
        if result not in RESULTS:
            out.append(f"{check} needs one result: {', '.join(RESULTS)}.")
            continue
        if thin(evidence):
            out.append(f"{check} is {result} without {'a reason' if result == 'N/A' else 'evidence or a note'}.")
        cited = set(FINDING.findall(evidence))
        live = {name for name in cited if log.get(name, ("", ""))[1] in ("Open", "Accepted")}
        if cited - set(log):
            out.append(f"{check} cites a finding that is not in the audit log.")
        if result in ("Failed", "Unknown") and not live:
            out.append(f"{check} is {result}, so it must cite an Open or Accepted finding (EA-...).")
        if any(log[name] == ("S1", "Open") for name in live):
            out.append(f"{check} cites an open S1 finding. Fix it before merging.")
    out.extend(f"{extra} is not a current check. Copy the table from the PR template." for extra in rows)
    return out


def fetch(path):
    request = urllib.request.Request(
        os.environ.get("GITHUB_API_URL", "https://api.github.com") + path,
        headers={"Accept": "application/vnd.github+json",
                 "Authorization": "Bearer " + os.environ["GITHUB_TOKEN"]})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if error.code < 500 or attempt == 3:
                raise
        except OSError:
            if attempt == 3:
                raise
        time.sleep(2 ** attempt)


def changed_files(base):
    files, page = set(), 1
    while True:
        batch = fetch(f"{base}/files?per_page=100&page={page}")
        for item in batch:
            files.update(filter(None, (item["filename"], item.get("previous_filename"))))
        if len(batch) < 100:
            return files
        page += 1


def main():
    log = findings(AUDIT.read_text(encoding="utf-8"))
    base = f"/repos/{os.environ['GITHUB_REPOSITORY']}/pulls/{int(os.environ['PR_NUMBER'])}"
    pull = fetch(base)
    files = changed_files(base)
    if len(files) < pull["changed_files"]:
        print("::error::Could not list every changed file, so the gate cannot be checked.")
        return 1
    if pull["user"]["type"] == "Bot" and not any(map(PERSON_FACING.match, files)):
        print("Quality gate not needed: opened by a bot, nothing person-facing changed.")
        return 0
    found = problems(pull["body"], files, log)
    for problem in found:
        clean = problem.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
        print(f"::error title=Experience quality gate::{clean}")
    if found:
        print("Edit the PR description, then choose Re-run failed jobs. Guide: docs/ui/EXPERIENCE-AUDIT.md")
        return 1
    print("Quality gate complete.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
