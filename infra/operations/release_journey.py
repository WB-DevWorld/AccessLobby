#!/usr/bin/env python3
"""Sign in to staging right after an install and bind the result to that release.

Runs the scheduled sign-in check (infra/scripts/sign_in_journey.py), then
confirms staging still serves the same release: otherwise the result belongs to
no release and is not recorded. Without a test account a sign-in is not proven,
but a missing sign-in page still counts as a failure. Nothing here opens a
connected app yet. It reports and never fails the run.
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import time

import promote_staging as release
from ops_core import OpsError, timestamp

CHECK = Path(__file__).resolve().parents[1] / "scripts" / "sign_in_journey.py"


def sign_in():
    """The credentials stay in the environment and reach only this check."""
    done = subprocess.run([sys.executable, str(CHECK), "--web-origin", release.WEB, "--issuer", release.ISSUER],
                          capture_output=True, timeout=240)
    report = json.loads(done.stdout)
    if report.get("contract") != "accesslobby.sign-in-journey.v1":
        raise ValueError("unexpected report")
    return report


def callback(report):
    if report["passed"] is not True:
        return "failed"
    passed = {step["step"] for step in report["steps"] if step["passed"] is True}
    whole = report["account"] is True and {"sign_in_page", "sign_in", "account_page", "sign_out"} <= passed
    return "passed" if whole else "not_run"


def observe(source, tree, *, check=sign_in, readback=release.public_readback, pause=30):
    result = callback(check())
    if result == "failed":
        time.sleep(pause)
        result = callback(check())
    readback(source)
    # Each check starts with an empty cookie jar, so it is never a returning session.
    return {"contract": "accesslobby.staging-release-journey.v1", "target": "staging", "source": source, "tree": tree,
            "session": "fresh", "callback": result, "peerAction": "not_run", "observedAt": timestamp()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("source", "tree", "receipt"):
        parser.add_argument("--" + name, required=True)
    args = parser.parse_args()
    try:
        receipt = observe(args.source, args.tree)
    except OpsError:
        print("::warning title=Sign-in check not recorded::Staging no longer serves this release.")
    except (OSError, KeyError, TypeError, ValueError, subprocess.TimeoutExpired):
        print("::warning title=Sign-in check not recorded::The check gave no result.")
    else:
        Path(args.receipt).write_text(json.dumps(receipt, sort_keys=True))
        print(json.dumps(receipt, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
