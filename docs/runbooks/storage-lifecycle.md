# Storage lifecycle

How AccessLobby finds what uses a server's disk, and the rules any cleanup must follow ([STO-001](../handoff/decisions/STO-001.md)). **Today there is only a report. Nothing here removes anything, and no server runs it yet.**

## The report

`infra/operations/storage_report.py` asks the local Docker engine what exists and writes a dry-run plan. It sends only GET requests, from a fixed list. It cannot remove, stop or change anything in Docker.

It needs root on the server, because the Docker socket does. Copy `storage_report.py` and `ops_core.py` into one root-owned folder, and make a root-owned policy file with mode 0600:

```json
{"contract": "accesslobby.storage-policy.v1", "environment": "staging",
 "repositories": ["ghcr.io/wb-devworld/accesslobby-api", "ghcr.io/wb-devworld/accesslobby-web",
                  "ghcr.io/wb-devworld/accesslobby-iam-gateway"],
 "keep_releases": 2, "minimum_age_hours": 24, "quiet_minutes": 30,
 "state_dir": "/var/lib/accesslobby-storage"}
```

The state folder must exist, belong to root and be closed to others. Then:

```sh
python3 storage_report.py --policy /etc/accesslobby-storage/policy.json
```

It prints totals, saves `storage-latest.json`, and adds a line to `storage-history.jsonl`. The history is the baseline: compare it before and after every change. Docker measures each volume while it answers, so run the report at a quiet time and not more than once a day. Other teams' images are counted, never named. Keep the files private all the same.

## What each result means

| Result | Meaning |
| --- | --- |
| `in_use` | A container in any state, or a service without containers, uses it |
| `other_owner` | It also or only belongs to a repository that the policy does not list |
| `no_registry_copy` | It may exist only on this server |
| `unknown` | It has no name, or its age cannot be trusted |
| `kept_release` | One of the newest unused releases, kept for going back |
| `waiting` | It could go, but has not been unused for long enough in every report |
| `removable` | A later cleanup might remove it, after asking everything again |

The policy file can make these rules stricter, never looser: at least two unused releases stay, and at least 24 hours pass. An unknown setting, a file that others can change, or an incomplete answer from Docker stops the report.

Volumes, databases, backups and networks have no removal rule at all. A build cache is shown as one number, because it is shared by every team on a server.

## The rehearsal

`infra/scripts/storage_rehearsal.py` proves the rules before a cleanup exists. It starts its own Docker engine in a temporary folder and runs a prototype cleanup there. The prototype refuses every other place. It needs root and Docker, and takes about a minute:

```sh
sudo python3 infra/scripts/storage_rehearsal.py
```

| Must hold | How it is tested |
| --- | --- |
| Running apps are unaffected | An app that writes ten times a second keeps its container, start time and rhythm |
| Active data is protected | Every record that app wrote is there, in order |
| Active builds and deployments are protected | A build on an image finishes while that image is removed |
| Shared caches are preserved | With a size limit the dependency layer survives; a full wipe is measured beside it |
| User data cannot be deleted | A volume that no container uses is byte-for-byte the same |
| Ownership and permissions hold | Another team's, a shared and a local image stay; unsafe policies and ordinary users are refused |
| Races are safe | A container appears before the check, and between check and removal; deployments run during the cleanup |
| It can be watched, audited and stopped | The run is killed, then stopped, and finishes later; each removal has an intent and a result in the log |

The dependency step in the cache test is simulated, so its times show the effect and not our real build times. The rehearsal does not cover Dokploy, a full disk or a real server's load. Run it after any change to `storage_report.py`; CI runs only the unit tests.

## Before a cleanup may exist on a server

1. The report has run for seven days, and its owner has read the plan.
2. The rehearsal passes on the exact version.
3. The owner has agreed, for that server. On a shared server the change affects every team.
4. Dokploy's own daily cleanup is switched off in the same step. It removes every unused image and all build cache, whatever these rules say.
5. The way back is ready: switch the job off. Removed releases download again from the registry.
