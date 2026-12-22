#!/usr/bin/env python3
"""Measure how long staging's public surfaces are down while a release installs.

Samples three public pages every two seconds until told to stop (SIGTERM), then
waits briefly for each to recover. It signs in to nothing, so it times service
availability, not a person's sign-in. It never fails the installation.

An outage is reported as a range. At least: first to last failed sample. At
most: the last good sample before it to the first of two good samples after it.
The budget is judged on "at most"; an outage without both ends is inconclusive.
"""
import argparse
import json
from pathlib import Path
import signal
import sys
import threading
import time
from urllib import error, request

import promote_staging as release
from ops_core import timestamp

INTERVAL, TIMEOUT, SETTLE = 2, 5, 45
BUDGET = 90  # Seconds, accepted by the owner in December 2026.
SURFACES = {"sign_in_service": release.ISSUER + "/.well-known/openid-configuration",
            "api": release.API + "/health/ready", "website": release.WEB + "/"}


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def available(address):
    opener = request.build_opener(NoRedirect)
    asked = request.Request(address, headers={"User-Agent": "accesslobby-preflight/1.0", "Cache-Control": "no-store"})
    try:
        with opener.open(asked, timeout=TIMEOUT) as response:
            response.read(1024)
            return response.status == 200
    except (error.URLError, OSError, ValueError):
        return False


def settled(samples):
    return len(samples) >= 2 and samples[-1][2] and samples[-2][2]


def summarize(samples):
    """samples: (started, finished, passed) in seconds, oldest first."""
    outages, position = [], 0
    while position < len(samples):
        if samples[position][2]:
            position += 1
            continue
        end = position
        while end < len(samples) and not (samples[end][2] and end + 1 < len(samples) and samples[end + 1][2]):
            end += 1
        failed = [sample for sample in samples[position:end] if not sample[2]]
        known = position > 0 and end < len(samples)
        outages.append({"atLeastSeconds": round(failed[-1][0] - failed[0][0], 1),
                        "atMostSeconds": round(samples[end][1] - samples[position - 1][0], 1) if known else None})
        position = end
    if len(samples) < 2 or any(row["atMostSeconds"] is None for row in outages):
        result = "inconclusive"
    elif not outages:
        result = "no_failure_observed"
    else:
        result = "within_budget" if max(row["atMostSeconds"] for row in outages) < BUDGET else "over_budget"
    return {"result": result, "samples": len(samples), "outages": outages}


def watch(address, samples, stop, check=available, interval=INTERVAL, settle=SETTLE):
    deadline = None
    while True:
        started = time.monotonic()
        passed = check(address)
        samples.append((started, time.monotonic(), passed))
        if stop.is_set():
            deadline = deadline or time.monotonic() + settle
            if settled(samples) or time.monotonic() >= deadline:
                return
            time.sleep(interval)
        else:
            stop.wait(max(0, interval - (time.monotonic() - started)))


def start():
    """Begin sampling every surface. The returned function stops and summarizes."""
    stop, found = threading.Event(), {name: [] for name in SURFACES}
    threads = [threading.Thread(target=watch, args=(address, found[name], stop), daemon=True)
               for name, address in SURFACES.items()]
    for thread in threads:
        thread.start()

    def finish():
        stop.set()
        for thread in threads:
            thread.join()
        return {name: summarize(samples) for name, samples in found.items()}
    return finish


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("source", "tree", "receipt"):
        parser.add_argument("--" + name, required=True)
    args = parser.parse_args()
    stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    finish = start()
    stop.wait()
    receipt = {"contract": "accesslobby.staging-downtime.v1", "target": "staging", "source": args.source,
               "tree": args.tree, "intervalSeconds": INTERVAL, "budgetSeconds": BUDGET,
               "surfaces": finish(), "observedAt": timestamp()}
    Path(args.receipt).write_text(json.dumps(receipt, sort_keys=True))
    print(json.dumps(receipt, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
