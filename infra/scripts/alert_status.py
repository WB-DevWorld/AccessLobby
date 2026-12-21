#!/usr/bin/env python3
"""Read the public alarm state of the web app and the API (ADR 036).

Fails when either reports "attention" (now), "recent" (within twelve hours, now
over) or "unknown". A release from before ADR 036
answers 404 and is reported as not installed, without failing.
"""
import argparse
import json
import sys

if __package__:
    from .staging_preflight import checked_url, json_object, read_url
else:
    from staging_preflight import checked_url, json_object, read_url

MEANING = {"serverErrors": "server errors", "signInFailures": "failed sign-ins"}


def read_state(origin):
    try:
        status, body, _ = read_url(origin + "/health/alerts", accept="application/json")
        if status == 404:
            return "not_installed", []
        value = json_object(body)
        checks = value["checks"]
        if status != 200 or value["status"] not in {"ok", "recent", "attention", "unknown"} or not isinstance(checks, dict):
            raise ValueError("unexpected alarm state")
        return value["status"], sorted(MEANING[name] for name, state in checks.items()
                                       if name in MEANING and state in {"recent", "attention", "unknown"})
    except (OSError, ValueError, KeyError, TypeError):
        return "unreadable", []


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True, choices=("staging", "production"))
    parser.add_argument("--web-origin", required=True)
    parser.add_argument("--api-origin", required=True)
    args = parser.parse_args()
    failed = False
    for name, origin in (("web", args.web_origin), ("api", args.api_origin)):
        state, causes = read_state(checked_url(origin, origin=True))
        print(json.dumps({"target": args.target, "service": name, "state": state, "causes": causes}))
        if state == "not_installed":
            print(f"::warning title={args.target} {name}::This release has no alarm state yet. It starts with the next install.")
        elif state != "ok":
            failed = True
            detail = {"attention": "Too many in the last 30 minutes: ", "recent": "Too many within the last 12 hours, now over: ",
                      "unknown": "Cannot currently be watched: "}.get(state)
            print(f"::error title={args.target} {name} needs attention::"
                  + (detail + ", ".join(causes) if detail and causes else "The alarm state could not be read."))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
