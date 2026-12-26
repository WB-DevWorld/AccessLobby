#!/usr/bin/env python3
"""Decide how much of CI this run needs (DEL-003). Prints the reason; writes ``mode``.

``reuse``  a push to main whose exact commit already passed every CI job in the merge queue.
``light``  a pull request that changes only the documentation paths below. The queue still
           runs everything on it before it can merge.
``full``   everything else, and whenever anything is missing, unexpected or unreadable.
"""
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

REPO = "WB-DevWorld/AccessLobby"
API = "https://api.github.com/repos/" + REPO
WORKFLOW = ".github/workflows/ci.yml"
QUEUE = "gh-readonly-queue/main/"
SHA = re.compile(r"[0-9a-f]{40}\Z")
# Every other job in ci.yml, by the name GitHub reports. test_ci_scope.py keeps this complete.
JOBS = frozenset({"fast-checks", "release-slot", "quality-gate", "native-postgres-inspection",
                  "Application and release tests", "iam-smoke", "private-iam-console", "verify"})
SCOPE_JOB = "ci-scope"
# Markdown that no build, image, database or browser test reads.
DOCUMENTS = re.compile(r"(?:docs/(?:adr|handoff|runbooks|ui)/(?:\w[\w.-]*/)*\w[\w.-]*|README|AGENTS|CLAUDE|CONTRIBUTING|SECURITY|PROJECT_KNOWLEDGE_INDEX)\.md\Z")
MAX_FILES = 300
ATTEMPTS, PAUSE_SECONDS = 7, 10


class Unsure(Exception):
    """The proof is missing or not what it must be: run everything."""


def need(condition, reason):
    if not condition:
        raise Unsure(reason)


class Api:
    def __init__(self, token):
        self.headers = {"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json",
                        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "AccessLobby-CI-Scope"}

    def get(self, path, query=None):
        url = API + path + ("?" + urllib.parse.urlencode(query) if query else "")
        with urllib.request.urlopen(urllib.request.Request(url, headers=self.headers), timeout=30) as response:
            return json.load(response)


def same_repository(value):
    return isinstance(value, dict) and str(value.get("full_name", "")).lower() == REPO.lower()


def queue_run(api, sha, sleep):
    """The one finished merge-queue run of this workflow file for exactly ``sha``."""
    for attempt in range(ATTEMPTS):
        found = api.get("/actions/runs", {"head_sha": sha, "event": "merge_group", "per_page": 100})
        need(found["total_count"] == len(found["workflow_runs"]), "the list of queue runs is incomplete")
        runs = [run for run in found["workflow_runs"] if run["path"] == WORKFLOW]
        need(len(runs) == 1, f"{len(runs)} queue runs of this workflow for this commit, not one")
        # The group merges on its required checks, a moment before the run itself is marked finished.
        if runs[0]["status"] == "completed" or attempt + 1 == ATTEMPTS:
            return runs[0]
        sleep(PAUSE_SECONDS)


def reuse(api, sha, sleep=time.sleep):
    """Return the queue run's ID, or raise Unsure."""
    run = queue_run(api, sha, sleep)
    need(run["event"] == "merge_group", "the run is not from the merge queue")
    need(run["head_sha"] == sha, "the run tested another commit")
    need(str(run["head_branch"]).startswith(QUEUE), "the run is not from main's queue")
    need(same_repository(run["repository"]) and same_repository(run["head_repository"]), "the run is from another repository")
    need(run["status"] == "completed" and run["conclusion"] == "success", "the queue run did not pass")
    for attempt in range(ATTEMPTS):
        listed = api.get(f"/actions/runs/{int(run['id'])}/jobs", {"filter": "latest", "per_page": 100})
        jobs = listed["jobs"]
        # GitHub can mark the run finished a moment before its last job.
        if all(job["status"] == "completed" for job in jobs) or attempt + 1 == ATTEMPTS:
            break
        sleep(PAUSE_SECONDS)
    need(listed["total_count"] == len(jobs), "the list of jobs is incomplete")
    names = [job["name"] for job in jobs]
    need(len(names) == len(set(names)) and set(names) - {SCOPE_JOB} == JOBS, "the queue run's jobs are not the expected ones")
    for job in jobs:
        need(job["run_id"] == run["id"] and job["head_sha"] == sha, "a job belongs to another run or commit")
        need(job["name"] == SCOPE_JOB or (job["status"] == "completed" and job["conclusion"] == "success"),
             f"queue job {job['name']!r} did not pass")
    return int(run["id"])


def documents_only(api, number, head):
    """Return the number of changed files, or raise Unsure."""
    need(re.fullmatch(r"[1-9][0-9]{0,8}", number) is not None, "no pull request number")
    pull = api.get("/pulls/" + number)
    need(pull["head"]["sha"] == head, "the pull request has a newer commit")
    total = pull["changed_files"]
    need(type(total) is int and 0 < total <= MAX_FILES, "no changed files, or too many to check")
    files = []
    for page in range(1, (total + 99) // 100 + 1):
        files += api.get(f"/pulls/{number}/files", {"per_page": 100, "page": page})
    need(len(files) == total, "the list of changed files is incomplete")
    for item in files:
        for path in [item["filename"]] + ([item["previous_filename"]] if item["status"] == "renamed" else []):
            need(DOCUMENTS.match(path) is not None, "it changes more than documentation")
    return total


def decide(env, api, sleep=time.sleep):
    """Return (mode, reason). Never raises: any doubt means the full tests."""
    try:
        need(env.get("GITHUB_REPOSITORY", "").lower() == REPO.lower(), "another repository")
        # Somebody re-running by hand wants the tests, not the earlier answer.
        need(env.get("GITHUB_RUN_ATTEMPT") == "1", "a re-run always tests everything")
        event, sha = env.get("GITHUB_EVENT_NAME"), env.get("GITHUB_SHA", "")
        if event == "push":
            need(env.get("GITHUB_REF") == "refs/heads/main" and SHA.match(sha), "not a push to main")
            return "reuse", f"{sha[:7]} passed every job in merge-queue run {reuse(api, sha, sleep)}"
        if event == "pull_request":
            head = env.get("PR_HEAD_SHA", "")
            need(SHA.match(head), "no pull request commit")
            return "light", f"only documentation changes ({documents_only(api, env.get('PR_NUMBER', ''), head)} files)"
        raise Unsure(f"event {event}")
    except Unsure as doubt:
        return "full", str(doubt)
    except (urllib.error.URLError, OSError, KeyError, TypeError, ValueError, AttributeError, IndexError) as error:
        return "full", f"GitHub's answer could not be read ({type(error).__name__})"


def main(env=os.environ, api=None, out=sys.stdout):
    mode, reason = decide(env, api or Api(env.get("GITHUB_TOKEN", "")))
    print(f"ci-scope: {mode}: {reason}", file=out)
    with open(env["GITHUB_OUTPUT"], "a") as output:
        output.write(f"mode={mode}\n")
    if env.get("GITHUB_STEP_SUMMARY"):
        with open(env["GITHUB_STEP_SUMMARY"], "a") as summary:
            summary.write(f"CI scope: **{mode}**. {reason}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
