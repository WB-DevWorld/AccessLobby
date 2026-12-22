#!/usr/bin/env python3
"""Hold a merge-queue entry until main's newest commit has been released (DEL-002).

Publishing and staging promotion only take main's tip. If a merge lands while the
previous commit is still in CI, publish or install, that release is superseded, and
a busy queue could keep staging from ever updating. This check runs on
``merge_group`` only. It waits until this entry is built on main's current tip
(the base contains main), then until that commit's push CI, publish and staging
promotion have finished with any result. Entries waiting on the same tip can merge
together or in quick succession; the newest of them is released next, and entries
built after it wait for that release. A failed or
cancelled step ends the wait as well, and so does the wait's own limit (with a
warning): the queue never stalls on a bad or stuck release, which the release
alerts report separately. With automatic staging installs off, the wait ends once
publishing has finished.
"""
import calendar
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

REPO = "WB-DevWorld/AccessLobby"
API = "https://api.github.com/repos/" + REPO
WORKFLOWS = (
    ("CI", "ci.yml", "push"),
    ("Publish immutable images", "publish.yml", "workflow_run"),
    ("Promote audited staging application", "promote-staging.yml", "workflow_run"),
)
# How long a finished step may go without its follow-up run appearing before the
# follow-up is taken as not triggered (for example a publish skipped as superseded).
START_GRACE_SECONDS = 300
POLL_SECONDS = 30
# Well below the ruleset's 180-minute check limit (which also counts time spent
# waiting for runners), so a stuck run never drops the entry.
DEADLINE_SECONDS = 100 * 60


class Api:
    def __init__(self, token):
        self.headers = {"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json",
                        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "AccessLobby-Release-Slot"}

    def get(self, path, query=None):
        url = API + path + ("?" + urllib.parse.urlencode(query) if query else "")
        request = urllib.request.Request(url, headers=self.headers)
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)


def parse_time(value):
    return calendar.timegm(time.strptime(value, "%Y-%m-%dT%H:%M:%SZ"))


def latest_run(api, workflow, sha, event):
    runs = api.get("/actions/workflows/" + workflow + "/runs",
                   {"head_sha": sha, "event": event, "branch": "main", "per_page": 20}).get("workflow_runs", [])
    # A skipped run counts as not started: when two commits' CI finish close together,
    # GitHub files both triggered runs under main's tip, and the first is skipped as
    # superseded while the real one starts a minute later. The grace period decides.
    runs = [run for run in runs if run.get("head_sha") == sha and run.get("event") == event
            and run.get("conclusion") != "skipped"]
    return max(runs, key=lambda run: (run.get("created_at") or "", run.get("id") or 0), default=None)


def release_state(api, sha, now, staging_cd=True):
    """Return (done, reason) for main's commit ``sha``."""
    previous_finished = None
    for name, workflow, event in WORKFLOWS if staging_cd else WORKFLOWS[:2]:
        run = latest_run(api, workflow, sha, event)
        if run is None:
            if previous_finished is not None and now - previous_finished >= START_GRACE_SECONDS:
                return True, f"{name} did not start for {sha[:7]}; nothing left to wait for"
            return False, f"waiting for {name} to start for {sha[:7]}"
        if run.get("status") != "completed":
            return False, f"waiting for {name} run {run.get('id')} ({run.get('status')}) for {sha[:7]}"
        if run.get("conclusion") != "success":
            return True, f"{name} run {run.get('id')} ended {run.get('conclusion')} for {sha[:7]}; not waiting further"
        previous_finished = parse_time(run.get("updated_at"))
    if not staging_cd:
        return True, f"{sha[:7]} is published; automatic staging installs are off"
    return True, f"{sha[:7]} is published and its staging promotion has finished"


def check(api, base, now, staging_cd=True):
    """Return (done, reason) for one poll."""
    main = api.get("/git/ref/heads/main")["object"]["sha"]
    if main != base:
        compare = api.get("/compare/" + main + "..." + base)
        if compare.get("status") != "ahead" or compare.get("behind_by") != 0:
            return False, f"waiting for main ({main[:7]}) to reach this entry's base {base[:7]}"
    return release_state(api, main, now, staging_cd)


def main(env=os.environ, clock=time.time, sleep=time.sleep, api=None, out=sys.stdout):
    base = env.get("MERGE_GROUP_BASE_SHA", "")
    if len(base) != 40 or any(c not in "0123456789abcdef" for c in base):
        print("release-slot: no merge-group base commit; nothing to wait for", file=out)
        return 0
    api = api or Api(env["GITHUB_TOKEN"])
    staging_cd = env.get("STAGING_CD_ENABLED") == "true"
    deadline = clock() + DEADLINE_SECONDS
    last = None
    while True:
        try:
            done, reason = check(api, base, clock(), staging_cd)
        except (urllib.error.URLError, OSError, KeyError, TypeError, ValueError) as error:
            done, reason = False, f"GitHub API unavailable ({type(error).__name__}); retrying"
        if reason != last:
            print("release-slot: " + reason, file=out, flush=True)
            last = reason
        if done:
            return 0
        if clock() >= deadline:
            print("::warning::release-slot: waited the full limit without seeing the release finish; "
                  "letting this entry merge (" + reason + ")", file=out)
            return 0
        sleep(POLL_SECONDS)


if __name__ == "__main__":
    sys.exit(main())
