"""Strict attributed20:25 protected-read summary; no host acceptance or execution."""
from pathlib import Path
import copy
import hashlib
import json

RETURN = "docs/qa/round16-2026-12-02/cursor-owner-forwarded-2025.json"
SOURCE = "8f63578deb485a9457522f2b8ff0d4b89bb2c588"
LOCAL = "3bc6f890b90531a81e211cea801b697a6d7a8a2c"
PRESERVED = "77fa7f0896311703ee73225bd09ca938785e0f34"
INTERVAL = "cursor-reported-3bc6f89-20261202-201800-202500"
ATTRIBUTION = "OWNER_FORWARDED_CURSOR_RETURN_NOT_INDEPENDENTLY_FETCHED"
# Root must copy the original attributed JSON bytes; never reconstruct its facts.
RETURN_BYTES = 3358
RETURN_SHA256 = "77106bacc999c7a134d412a02620ee58e6e7fd47258c12b043e5b761c049276e"
FLAGS = ("published", "hostChanged", "privateDestinationAndRawSshLogsIncluded",
         "operatorMfaRequiredEnvironmentPresent", "separateAccessLobbyWorkerContainerFound",
         "accessLobbyCronJobFound", "installationSelected", "hostRolloutAccepted",
         "realMailOrProviderChanged", "productionReady")
STATUSES = ["AUTHENTICATED_READ_ONLY_ACCESS_WORKING", "PROTECTED_BASELINE_READ_PINS_MATCH",
    "BLOCKED_PENDING_QUALIFIED_SOURCE_AND_FIVE_IMAGE_INSPECTION", "BLOCKED",
    "NOT_RUN", "NOT_RUN", "NOT_RUN", "NOT_RUN", "BLOCKED", "BLOCKED", "BLOCKED", "NOT_RUN"]
SERVICES = [
    {"role": "api", "digest": "sha256:0b9f19a0dfe2698308f21b80f2414a64aca30a1e65cf9af6f4512091dd556ada", "container": "4504376d1a8c", "startedAt": "2026-11-28T13:16:27Z"},
    {"role": "web", "digest": "sha256:f6d9fce02f4d21a5dfd7528fefe8d4211c829b0870c95e005aa8dc1ffe0db7fb", "container": "8b51c1477787", "startedAt": "2026-11-28T13:16:32Z"},
    {"role": "iam", "digest": "sha256:e0e92a6697f8d022a8e96dbff6966f272687c32ff8637fa331a0fa8ec984653f", "container": "d9186d9d2352", "startedAt": "2026-11-25T15:52:27Z"},
    {"role": "staging-and-private-console-gateways", "digest": "sha256:0596f93a8bf4662f811645aedae7c28e4c5a5bebdce48fe94eefd531974d1558", "containers": ["1cf176cf3f61", "cd083ccf30a4"], "startedAt": "NOT_REPORTED"},
    {"role": "qualification-consumer", "digest": "sha256:b0017c89b6ba004c90ca3eb027964a1201f6bc125429cd01a6bad3010cc21d5f", "container": "af72676a6e16", "startedAt": "2026-11-30T14:39:30Z"},
]
FIELDS = {"contract", "attribution", "reportedAt", "localCommit", "localBranch", "published",
    "preservedQualificationCommit", "privateOperatorRoute", "earlierPublicPrincipalDenial", "hostChanged",
    "durablePinsMatchedRunningContainers", "durablePinRead", "privateDestinationAndRawSshLogsIncluded",
    "services", "apiAndWebSource", "iamEngine", "operatorMfaRequiredEnvironmentPresent",
    "separateAccessLobbyWorkerContainerFound", "accessLobbyCronJobFound", "identityMigrations", "identityCounts",
    "activeOwnerBootstrap20261127Grants", "activation", "firstPartyRealm", "backupRead", "partialCommandFailure",
    "packageStatuses", "reportedInterval", "installationSelected", "hostRolloutAccepted", "realMailOrProviderChanged",
    "productionReady", "production"}

def need(value, why):
    if not value:
        raise ValueError("protected_readback_refused:" + why)

def valid(record):
    need(type(record) is dict and set(record) == FIELDS, "record_schema")
    need(record["contract"] == "accesslobby.cursor-owner-forwarded-protected-readback.v1"
         and record["attribution"] == ATTRIBUTION and record["reportedAt"] == "2026-12-02T20:25:00Z"
         and record["localCommit"] == LOCAL and record["localBranch"] == "feat/wordpress-estate-qualification"
         and record["preservedQualificationCommit"] == PRESERVED, "attribution_local_custody")
    need(all(record[key] is False for key in FLAGS) and record["production"] == "NO_GO", "false_boundaries")
    need(record["privateOperatorRoute"] == "AUTHENTICATED_READ_ONLY_VIA_EXISTING_SSH_AGENT"
         and record["earlierPublicPrincipalDenial"] == "PRESERVED_HISTORICAL_RESULT_NOT_RETRIED"
         and record["durablePinsMatchedRunningContainers"] is True
         and record["durablePinRead"] == "EXISTING_DOKPLOY_COMPOSE_ENV_FOLLOWUP_COMMAND", "route_and_pins")
    need(record["services"] == SERVICES and record["apiAndWebSource"] == SOURCE
         and record["iamEngine"] == "26.7.4", "protected_runtime_identity")
    need(record["identityMigrations"] == ["001", "002", "003", "004", "005", "006", "009", "010", "011", "012", "013", "014", "015", "016", "017"]
         and record["identityCounts"] == {"persons": 15, "applications": 7, "organizations": 2}
         and all(type(value) is int for value in record["identityCounts"].values())
         and type(record["activeOwnerBootstrap20261127Grants"]) is int
         and record["activeOwnerBootstrap20261127Grants"] == 3, "schema_and_counts")
    activation = record["activation"]
    need(activation == {"job": "9057fab6-36be-4ece-a58b-85fd8666f72b", "status": "succeeded",
             "attempt": 1, "updatedAt": "2026-11-30T14:36:49Z", "requeued": False}
         and type(activation["attempt"]) is int and activation["requeued"] is False, "accepted_activation_not_requeued")
    realm = record["firstPartyRealm"]
    need(realm == {"accessTokenLifespanSeconds": 300, "verifyEmail": False}
         and type(realm["accessTokenLifespanSeconds"]) is int and realm["verifyEmail"] is False, "realm_readback")
    backup = record["backupRead"]
    need(backup == {"date": "2026-11-28", "identityAndIamDumpHashesMatchRecordedValues": True,
             "hashValuesSuppliedInThisReturn": False, "newBackupCreated": False, "newIsolatedRestorePerformed": False}
         and backup["identityAndIamDumpHashesMatchRecordedValues"] is True
         and all(backup[k] is False for k in ("hashValuesSuppliedInThisReturn", "newBackupCreated", "newIsolatedRestorePerformed")),
         "historical_backup_read_only")
    failure = record["partialCommandFailure"]
    need(failure == {"exitCode": 1, "at": "2026-12-02T20:22:44Z", "phase": "compose_file_search",
             "reportedCause": "head received a trailing carriage return and rejected 40",
             "priorSchemaGrantActivationRealmReadsCollected": True,
             "durablePinsReadSuccessfullyInFollowingCommand": True, "wholeReadbackDiscarded": False}
         and type(failure["exitCode"]) is int
         and failure["priorSchemaGrantActivationRealmReadsCollected"] is True
         and failure["durablePinsReadSuccessfullyInFollowingCommand"] is True
         and failure["wholeReadbackDiscarded"] is False, "partial_failure_and_followup_preserved")
    need(record["packageStatuses"] == STATUSES
         and record["reportedInterval"] == {"start": "2026-12-02T20:18:00Z", "end": "2026-12-02T20:25:00Z", "seconds": 420}
         and type(record["reportedInterval"]["seconds"]) is int, "packages_and_measured_interval")

def summary(record):
    return {"contract": "accesslobby.latest-protected-readback.v1", "evidence": RETURN,
        "attribution": ATTRIBUTION, "reportedAt": record["reportedAt"], "localCommit": LOCAL,
        "preservedQualificationCommit": PRESERVED, "localCommitPublished": False,
        "privateOperatorRoute": record["privateOperatorRoute"], "durablePinsMatchedRunningContainers": True,
        "apiAndWebSource": SOURCE, "iamEngine": "26.7.4",
        "serviceDigests": {r["role"]: r["digest"] for r in SERVICES},
        "identityCounts": record["identityCounts"], "activeOwnerBootstrap20261127Grants": 3,
        "acceptedActivationJob": record["activation"]["job"], "packageStatuses": STATUSES,
        "evidenceScope": "ATTRIBUTED_PROTECTED_READ_ONLY_BASELINE_NO_NEW_INSTALLATION_OR_JOURNEY_ACCEPTANCE",
        "hostChanged": False, "installationSelected": False, "hostRolloutAccepted": False,
        "realMailOrProviderChanged": False, "productionReady": False, "production": "NO_GO"}

def consistent(record, tasks, verdict, clock):
    valid(record)
    expected = summary(record)
    for observed in (tasks["current_disposition"]["latestProtectedReadback"], verdict["latestProtectedReadback"]):
        need(type(observed) is dict and set(observed) == set(expected) and observed == expected, "mirrored_summary")
        need(all(observed[key] is False for key in ("localCommitPublished", "hostChanged", "installationSelected",
                 "hostRolloutAccepted", "realMailOrProviderChanged", "productionReady")), "summary_false_flags")
        need(observed["durablePinsMatchedRunningContainers"] is True, "summary_positive_bool")
    need(tasks["current_disposition"]["latest_cursor_return"] == verdict["latestCursorReturn"] == RETURN,
         "current_return_pointer")
    rows = [r for r in clock["workers"] if r["interval_id"] == INTERVAL]
    need(len(rows) == 1, "single_interval_id")
    same = [r for r in clock["workers"] if r["worker"] == "Cursor"
            and r["start"] == "2026-12-02T20:18:00Z" and r["end"] == "2026-12-02T20:25:00Z"]
    need(len(same) == 1 and same[0] == rows[0], "one_interval_import")
    row = rows[0]
    need(row["worker"] == "Cursor" and row["start"] == "2026-12-02T20:18:00Z"
         and row["end"] == row["last_observed_at"] == "2026-12-02T20:25:00Z"
         and row["state"] == "paused" and row["task_ids"] == ["R6.01", "R6.04", "R6.10"], "closed_imported_interval")

def verify(record, raw, tasks, verdict, clock):
    need(type(raw) is bytes and len(raw) == RETURN_BYTES
         and hashlib.sha256(raw).hexdigest() == RETURN_SHA256, "original_attributed_bytes")
    consistent(record, tasks, verdict, clock)
    negatives = [
        (0, ("attribution",), "INDEPENDENTLY_VERIFIED"), (0, ("localCommit",), PRESERVED),
        (0, ("preservedQualificationCommit",), LOCAL), (0, ("published",), True),
        (0, ("privateOperatorRoute",), "SSH_DENIED"), (0, ("earlierPublicPrincipalDenial",), "RETRIED"),
        (0, ("apiAndWebSource",), "f5c86cfbea3b36bca16be7e75dd076d540cfe9cb"),
        (0, ("iamEngine",), "26.8.2"), (0, ("services", 0, "digest"), "sha256:" + "0" * 64),
        (0, ("identityCounts", "persons"), 16), (0, ("activeOwnerBootstrap20261127Grants",), True),
        (0, ("activation", "requeued"), True), (0, ("activation", "attempt"), True),
        (0, ("partialCommandFailure", "durablePinsReadSuccessfullyInFollowingCommand"), False),
        (0, ("partialCommandFailure", "wholeReadbackDiscarded"), True),
        (0, ("backupRead", "newIsolatedRestorePerformed"), True),
        (0, ("installationSelected",), 0), (0, ("hostRolloutAccepted",), True),
        (0, ("productionReady",), True), (0, ("reportedInterval", "seconds"), 900),
        (1, ("current_disposition", "latest_cursor_return"), "missing"),
        (2, ("latestCursorReturn",), "missing"),
        (2, ("latestProtectedReadback", "hostRolloutAccepted"), 0),
    ]
    for index, path, value in negatives:
        copies = copy.deepcopy([record, tasks, verdict, clock])
        parent = copies[index]
        for key in path[:-1]:
            parent = parent[key]
        parent[path[-1]] = value
        try:
            consistent(*copies)
        except (ValueError, KeyError, TypeError):
            continue
        raise ValueError("protected_readback_negative_accepted:" + str(path))
    copied = copy.deepcopy(clock)
    duplicate = copy.deepcopy(next(r for r in copied["workers"] if r["interval_id"] == INTERVAL))
    duplicate["interval_id"] += "-duplicate"
    copied["workers"].append(duplicate)
    try:
        consistent(record, tasks, verdict, copied)
    except (ValueError, KeyError, TypeError):
        pass
    else:
        raise ValueError("duplicate_protected_readback_interval_accepted")
    return {"contract": "accesslobby.protected-readback-guard.v1", "passed": True,
        "latestCursorReturn": RETURN, "attributionRetained": True, "authenticatedReadOnlyRoute": True,
        "newContradictionsRefused": len(negatives) + 1, "single420SecondImport": True,
        "hostRolloutAccepted": False, "productionReady": False}
