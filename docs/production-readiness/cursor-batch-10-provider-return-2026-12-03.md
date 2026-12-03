# Cursor batch10 — reconcile empty provider prefixes and prepare the approved test

This supplements [qualified batch09](cursor-batch-09-round18-2026-12-03.md).
It is a continuation of the existing twelve packages, with no new tool release
or installation selected. Use batch09's fail-fast qualification gate and verify
its actual-main `3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22`, tree
`06f7836cabe2eb8832e70e32125ebd8017f15cda`, and all seven executing hashes
before its source-bound commands. The reported listing used accepted `9f15350`
bytes; preserve that provenance. In particular, do not relabel its monitor
bytes as the changed round18 monitor. The evidence checkout is not runtime code.

Preserve `77fa7f0`, `3bc6f89`, `ce04d76` and local unpublished evidence
`57d68797d519021b2ffe2dac609a834675a20484`; establish actual ancestry before
publishing through the existing qualification workflow. Keep the failed listing
report privately. Do not retry the historical denied public route.

## Consume the actual result

The owner-forwarded return reports signed read-only listing at
`2026-12-03T11:59:31Z`–`2026-12-03T11:59:32Z`, with
`approved_prefix_empty` for each of two bounded prefixes. The accepted inspector
raises this only after a successful ListObjectsV2 response, exact echoed prefix,
completed pagination and no accumulated current object entries. Its report
leaves `listingComplete` false because this is a refused empty selection.
The private original report has not been independently fetched by the coordinator.

This is FAIL for the inspected provider/recovery package. It does not establish
an empty bucket/account, absence of historical versions or backups elsewhere,
successful capture, or a specific Dokploy failure cause. No download followed.
The one-character configuration prefix was deliberately excluded; it remains
uninspected. Length one alone is not an inspector validation error. Do not widen
it to a root/account listing or declare configuration recovery accepted.

Dokploy `v0.31.1` reportedly has three enabled jobs, each retaining30 copies:
web-server03:00, IAM03:15 and identity03:30 UTC. The33 `done` records, newest
at03:30 on3December, are control-plane history rather than proof of provider
objects. Preserve the schedules, destinations and retention settings.

## Resolve the provider discrepancy without changing scope

1. Through the working private route, compare each exact authorized endpoint,
   region, bucket and role prefix used by the failed read with the corresponding
   installed Dokploy job and destination. Inspect the actual writer's path
   construction in the installed version. Keep values and object names private;
   return categorical match/mismatch results and safe job/receipt identifiers.
2. Inspect the latest scheduled job's existing private execution log and capture
   output. Distinguish attempted capture, dump exit, upload result and final job
   status. Do not infer an object key, format, encryption, checksum or successful
   upload from `done`. Establish the archive reader and independent trusted
   capture reference from actual records, not from a new hash of a download.
3. If those records identify an object inside the existing approved bounded
   scope, use batch09's supported exact selection/ETag/version inspection and
   conditional full read. Use a new private output directory and retain the
   failed original report. If they identify a different location, resolve that
   exact destination and its authorization before using it; do not search wider
   prefixes or silently switch buckets. If the same inputs are unchanged and
   no new object is established, retain FAIL instead of repeating the same list.
4. Establish the actual configuration job's meaningful bounded object scope from
   its writer/logs before inspecting it. Do not treat the excluded prefix as
   tested, or invent a replacement prefix. If the capture never produced an
   object, identify the actual dump/upload error and repair the existing capture
   path within its established policy. Keep unrelated recovery points intact.

No host `pg_dump` was found. That blocks a host-client capture selection; it does
not establish absence of a supported client in the existing database/container
mechanism. Read the actual client/server versions and immutable container identity
before selecting that mechanism. Do not install competing jobs to bypass this
discrepancy. The CMS runner remains unselected without its exact configuration,
public recipient certificate, protected dump clients and verified retention scope.
Recover an existing public certificate only from its established independent
custody and verify its fingerprint; never move the private recovery key onto the
backup host or invent CMS receipts for Dokploy archives.

After the discrepancy is resolved, batch09 still requires fresh corresponding
two-store/configuration captures, actual-format independent isolated restoration,
genuine fresh login and an untouched rollback pair before an IAM transition.
Keep `26.8.2` helpers refused against the reported installed `26.7.4`.

## Initialize the already approved one-off monitoring test when eligible

Use the existing private monitoring handoff dated1December (version4), which
contains the approved recipient and explicitly authorizes a private0600 test
configuration and0700 test state/work directories. Keep its recipient, sender,
credentials and exact private paths outside Git, issue bodies and public logs.
Read the existing sender/provider/login/password reference through authorized
custody without rewriting realm SMTP settings, port policy or credentials.

First reconcile every attempt associated with this same approval across older
sources, routes, event fingerprints, state locations and private/provider records.
The earlier committed result, ce04 and57d returns report no SMTP submission; do
not treat absence of one host outbox as complete history. A known ACK, uncertain
submission, contradictory or missing required history still stops submission.
A changed source, new event/runId/state directory or dedup-window expiry grants
no additional send. Preserve existing event/state references if they exist.

If custody confirms this approval has never been submitted and no earlier
configuration/event/state was created, initialize its first test-only protected
configuration and state under the established operator root. This preparation
is already authorized; an installed monitor service, backup completion, CMS
certificate, `pg_dump`, engine upgrade and login-event policy are not prerequisites
to direct `deliver_alert`. Do not install a timer or invoke the monitor cycle.

The minimal configuration has contract `accesslobby.operations.v1`, the existing
approved test environment, exact source `3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22`,
protected `state_dir` and `work_dir`, `tools:{}`, and `smtp` with exactly
`enabled:true`, existing `host`, integer `port`465 or587, `username`,
`password_file`, `sender`, the privately approved `recipient` and
`approved_destination:true`. No `monitor`, database, S3 or certificate section is
needed for the direct adapter. Use exclusive creation and private permissions;
reuse rather than overwrite any existing approved configuration or history.
If an actual existing credential/reference cannot be recovered, report that
specific missing input and continue the independent provider diagnosis.

Only for an established first-ever preparation, the following creates the fixed
test event exclusively. It performs no network request and sends no message.
Use batch09's clean isolated imports and actual source/hashes first. Resolve all
shell variables privately; the two configuration/event paths are outside Git.

~~~sh
set -eu
python3 -I -B - "$AL_TOOL_CHECKOUT/infra/operations" "$AL_MONITOR_TEST_CONFIG" "$AL_MONITOR_TEST_EVENT" <<'PYPREP'
import json, os, sys, uuid
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from ops_core import CONTRACT, load_config, secure_path, timestamp
os.umask(0o077)
config = load_config(sys.argv[2])
assert config['source'] == '3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22'
assert config['tools'] == {} and config['smtp']['enabled'] is True
assert config['smtp']['approved_destination'] is True
target = Path(sys.argv[3])
secure_path(target.parent, directory=True)
event = {'contract': CONTRACT, 'task': 'monitor', 'runId': uuid.uuid4().hex,
         'environment': config['environment'], 'source': config['source'],
         'completedAt': timestamp(), 'testOnly': True,
         'failures': [{'check': 'owner-approved-monitoring-test',
                       'error': 'controlled_delivery_test'}]}
fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
with os.fdopen(fd, 'w') as handle:
    json.dump(event, handle, sort_keys=True)
    handle.write('\n')
    handle.flush()
    os.fsync(handle.fileno())
print('approved_test_event_prepared_no_network_no_message')
PYPREP
~~~

Then use batch09's existing source-isolated, task-locked direct delivery adapter
once, after its final global-history checks. Do not run the whole monitor cycle
or another test recipe. Record SMTP acceptance, actual inbox arrival and human
response separately. Preserve known/uncertain acceptance and the private outbox
even if receipt writing fails; do not resubmit to obtain a cleaner result.

## Return the existing twelve packages

Return fresh actual outcomes, safe job/receipt IDs, executing source/tree/hashes,
targeted observations, and genuinely new observed UTC windows. Do not recount
old intervals or add workers' overlapping seconds. Preserve activation9057
at succeeded/attempt1; consumer callback502 remains until real acceptance
supersedes it. Counts not reread in57d retain their older dates. Installed account,
session, organization/operator, WordPress, human IAM/recovery and physical-device
journeys remain separate gates. Production remains `NO_GO`.
