#!/usr/bin/env python3
"""Say what one staging release run proves, and what it does not (REL-002).

A green run is not a deployment: a published candidate passes while the install
is skipped. This reads the run's jobs and receipts and keeps built, installed,
running and signed in apart. It only observes: it authorizes nothing, changes
nothing and never fails the run.

The report is public. It holds Git revisions, run numbers and fixed codes only;
text found in an input is never copied into it.
"""
import argparse
from datetime import datetime
import json
from pathlib import Path
import re
import sys

SHA = re.compile(r"[0-9a-f]{40}")
CODE = re.compile(r"[a-z][a-z0-9_]{0,63}")
WORKFLOW = ".github/workflows/promote-staging.yml"
VERIFY_STEP = "Verify publisher identity, exact Git tree and all five immutable images"
ROLES = ("api", "web", "iam", "iam-gateway")
RECEIPTS = {
    "installation": "accesslobby.staging-autoinstall.v1",
    "running": "accesslobby.staging-running-images.v1",
    "journey": "accesslobby.staging-release-journey.v1",
    "qualification": "accesslobby.staging-private-qualification.v1",
    "downtime": "accesslobby.staging-downtime.v1",
}
# A person signing in with no session, back through the callback, then using a peer app.
JOURNEY = {"callback": "sign_in", "peerAction": "peer_app"}
SURFACES = {"sign_in_service": "Sign-in service", "api": "API", "website": "Website"}
DOWNTIME = ("within_budget", "over_budget", "no_failure_observed", "inconclusive")
HEADLINES = {
    "no_candidate": "No release was selected by this run.",
    "candidate_only": "Built, not installed. Staging was not changed by this run.",
    "install_unconfirmed": "Evidence of the installation is missing. Check what staging is running.",
    "install_failed": "The installation failed. Check what staging is running.",
    "evidence_mismatch": "The evidence disagrees with this release. Nothing is proven.",
    "running_unconfirmed": "Installed, but the running images were not read back.",
    "journey_failed": "Installed, but a sign-in check failed.",
    "journey_pending": "Installed and running. A full sign-in is not proven yet.",
    "verified": "Installed, running, and a fresh sign-in reached a connected app.",
}
LABELS = {"candidate": "Built and audited", "qualification": "Private comparison", "pin": "Source pinned",
          "installation": "Installed", "running": "Running images match", "sign_in": "Fresh sign-in and callback",
          "peer_app": "Action in a connected app"}


def code(value, fallback):
    return value if isinstance(value, str) and CODE.fullmatch(value) else fallback


def moment(value):
    try:
        found = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return found if found.tzinfo else None
    except (AttributeError, ValueError):
        return None


def job_stage(jobs, name):
    """Omitted, repeated, skipped and failed jobs are different things."""
    rows = [row for row in jobs if isinstance(row, dict) and row.get("name") == name]
    if len(rows) != 1:
        return "missing", "job_missing" if not rows else "job_ambiguous"
    row = rows[0]
    if row.get("status") != "completed":
        return "missing", "job_unfinished"
    if row.get("conclusion") == "success":
        return "passed", None
    if row.get("conclusion") == "skipped":
        return "skipped", "job_skipped"
    return "failed", "job_failed"


def candidate_stage(jobs):
    state, reason = job_stage(jobs, "candidate")
    if state != "passed":
        return state, reason
    # A superseded publisher ends this job green without verifying anything.
    row = next(row for row in jobs if isinstance(row, dict) and row.get("name") == "candidate")
    steps = [step.get("conclusion") for step in row.get("steps") or [] if step.get("name") == VERIFY_STEP]
    return ("passed", None) if steps == ["success"] else ("skipped", "candidate_not_verified")


def bound(kind, receipt, source, tree):
    """Why this receipt is not about this release on staging, or None."""
    if not isinstance(receipt, dict) or receipt.get("contract") != RECEIPTS[kind]:
        return "receipt_invalid"
    if receipt.get("target") != "staging":
        return "different_target"
    # The private comparison names the release it checked `candidateSource`.
    if receipt.get("candidateSource" if kind == "qualification" else "source") != source:
        return "different_source"
    if kind != "qualification" and (tree is None or receipt.get("tree") != tree):
        return "different_tree"
    return None if moment(receipt.get("observedAt")) else "receipt_invalid"


def classify(run, jobs, *, tree=None, installation=None, running=None, journey=None, qualification=None,
             downtime=None):
    source = run.get("head_sha")
    stages = {name: ("not_run", "no_evidence") for name in LABELS}
    known = (run.get("path") == WORKFLOW and run.get("head_branch") == "main"
             and isinstance(source, str) and SHA.fullmatch(source))
    if known and any(isinstance(row, dict) and row.get("head_sha", source) != source for row in jobs):
        known = False
    if not known:
        return finish({**stages, "candidate": ("mismatch", "different_run")}, "evidence_mismatch", None, None, run)

    stages["candidate"] = candidate_stage(jobs)
    stages["pin"] = job_stage(jobs, "pin")
    stages["installation"] = job_stage(jobs, "install")
    if qualification is not None:
        problem = bound("qualification", qualification, source, tree)
        # The comparison is optional since STG-CD-001, but a wrong one is never ignored.
        stages["qualification"] = ("mismatch", problem) if problem else (
            ("passed", None) if qualification.get("status") == "passed" else
            ("failed", code(qualification.get("reason"), "comparison_failed")))

    if stages["installation"][0] == "passed":
        stages["installation"] = installed(installation, source, tree)
    elif stages["installation"][0] == "failed" and not bound("installation", installation, source, tree):
        stages["installation"] = "failed", code(installation.get("reason"), "job_failed")
    if stages["installation"][0] == "passed" and running is not None:
        stages["running"] = running_stage(running, source, tree, installation)
    if stages["installation"][0] == "passed" and journey is not None:
        stages.update(journey_stages(journey, source, tree, installation))

    states = {name: state for name, (state, _) in stages.items()}
    if "mismatch" in states.values():
        verdict = "evidence_mismatch"
    elif states["candidate"] != "passed":
        verdict = "no_candidate"
    elif states["installation"] == "failed" or states["pin"] == "failed":
        verdict = "install_failed"
    elif states["installation"] == "skipped":
        verdict = "candidate_only"
    elif states["installation"] != "passed" or states["pin"] != "passed":
        verdict = "install_unconfirmed"
    elif states["qualification"] == "failed":
        verdict = "evidence_mismatch"
    elif states["running"] != "passed":
        verdict = "running_unconfirmed"
    elif "failed" in (states["sign_in"], states["peer_app"]):
        verdict = "journey_failed"
    elif (states["sign_in"], states["peer_app"]) != ("passed", "passed"):
        verdict = "journey_pending"
    else:
        verdict = "verified"
    report = finish(stages, verdict, source, tree, run)
    if states["installation"] in ("passed", "failed") and downtime is not None:
        report["downtime"] = outages(downtime, source, tree)
    return report


def outages(receipt, source, tree):
    """Longest outage per surface, at most. Timing never changes the verdict."""
    rows = {}
    for name in SURFACES:
        rows[name] = {"result": "inconclusive", "atMostSeconds": None}
        if bound("downtime", receipt, source, tree):
            continue
        try:
            row = receipt["surfaces"][name]
            longest = max((outage["atMostSeconds"] for outage in row["outages"]), default=None)
        except (KeyError, TypeError):
            continue
        if row.get("result") in DOWNTIME and (longest is None or type(longest) in (int, float)):
            rows[name] = {"result": row["result"], "atMostSeconds": longest}
    return rows


def installed(receipt, source, tree):
    if receipt is None:
        return "missing", "receipt_missing"
    if isinstance(receipt, dict) and receipt.get("status") == "superseded":
        return "skipped", "superseded"
    problem = bound("installation", receipt, source, tree)
    if problem:
        return "mismatch", problem
    if receipt.get("status") in ("installed", "already-installed"):
        return "passed", None
    return "failed", code(receipt.get("reason"), "installation_failed")


def running_stage(receipt, source, tree, installation):
    problem = bound("running", receipt, source, tree)
    if problem:
        return "mismatch", problem
    if moment(receipt["observedAt"]) < moment(installation["observedAt"]):
        return "mismatch", "observed_before_install"
    if receipt.get("status") != "observed":
        return "not_run", code(receipt.get("reason"), "not_observed")
    roles = receipt.get("roles")
    if not isinstance(roles, dict) or set(roles) != set(ROLES):
        return "mismatch", "receipt_invalid"
    wrong = [role for role in ROLES if roles[role] != "match"]
    return ("mismatch", "running_image_differs") if wrong else ("passed", None)


def journey_stages(receipt, source, tree, installation):
    problem = bound("journey", receipt, source, tree)
    if not problem and moment(receipt["observedAt"]) < moment(installation["observedAt"]):
        problem = "observed_before_install"
    if problem:
        return {"sign_in": ("mismatch", problem)}
    if receipt.get("session") != "fresh":
        # Being let in on an existing session proves nothing about signing in.
        return {name: ("not_run", "not_a_fresh_sign_in") for name in JOURNEY.values()}
    found = {}
    for field, name in JOURNEY.items():
        value = receipt.get(field)
        found[name] = (("passed", None) if value == "passed" else
                       ("failed", "check_failed") if value == "failed" else ("not_run", "not_checked"))
    if found["sign_in"][0] != "passed" and found["peer_app"][0] == "passed":
        found["peer_app"] = ("not_run", "no_sign_in")
    return found


def finish(stages, verdict, source, tree, run):
    rows = {name: {"state": state, **({"reason": reason} if reason else {})}
            for name, (state, reason) in stages.items()}
    number = lambda key: run.get(key) if type(run.get(key)) is int else None
    return {"contract": "accesslobby.release-report.v1", "target": "staging", "verdict": verdict,
            "headline": HEADLINES[verdict], "source": source, "tree": tree, "runId": number("id"),
            "runAttempt": number("run_attempt"), "stages": rows, "authorizesDeployment": False}


def markdown(report):
    words = {"passed": "Yes", "failed": "**No, it failed**", "mismatch": "**No, the evidence does not match**",
             "skipped": "No, skipped", "missing": "No, evidence missing", "not_run": "Not proven"}
    lines = ["## Release proof: " + report["verdict"].replace("_", " "), "", report["headline"], ""]
    if report["source"]:
        lines += ["Release `" + report["source"] + "`", ""]
    lines += ["| Step | Proven | Detail |", "| --- | --- | --- |"]
    lines += [f"| {LABELS[name]} | {words[row['state']]} | {row.get('reason', '').replace('_', ' ')} |"
              for name, row in report["stages"].items()]
    if "downtime" in report:
        lines += ["", "| Down during this install | At most | Result |", "| --- | --- | --- |"]
        lines += [f"| {SURFACES[name]} | {'' if row['atMostSeconds'] is None else str(row['atMostSeconds']) + ' s'} | "
                  f"{row['result'].replace('_', ' ')} |" for name, row in report["downtime"].items()]
    return "\n".join(lines) + "\n"


def load(path):
    """Missing evidence is None. Unreadable evidence must not look missing."""
    if path is None or not path.is_file():
        return None
    try:
        if path.stat().st_size > 1024 * 1024:
            return {}
        return json.loads(path.read_bytes())
    except (OSError, ValueError):
        return {}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=Path, required=True, help="GitHub run JSON")
    parser.add_argument("--jobs", type=Path, required=True, help="GitHub jobs JSON of the same run")
    parser.add_argument("--tree", help="Git tree of the run's commit")
    for name in RECEIPTS:
        parser.add_argument("--" + name, type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--summary", type=Path)
    args = parser.parse_args()
    run, jobs = load(args.run), load(args.jobs)
    run = run if isinstance(run, dict) else {}
    jobs = jobs.get("jobs") if isinstance(jobs, dict) else None
    tree = args.tree if args.tree and SHA.fullmatch(args.tree) else None
    report = classify(run, jobs if isinstance(jobs, list) else [], tree=tree,
                      **{name: load(getattr(args, name)) for name in RECEIPTS})
    args.output.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    if args.summary:
        with args.summary.open("a") as summary:
            summary.write(markdown(report))
    level = "notice" if report["verdict"] in ("verified", "no_candidate") else "warning"
    print(f"::{level} title=Release proof::{report['headline']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
