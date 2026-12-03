# Cursor batch 09 — recoverable selection and independent operations

Prepared on 3 December 2026 for the existing private Cursor operator route.
Continue the standing mission through the twelve packages below. This batch
supplies the next operations steps; its commands have not run on the host.
Production remains `NO_GO`.

## Qualification gate before these source-bound commands

The coordinator prepares this successor batch without executing it on the host.
Use it only when the current canonical round18 record explicitly accepts
actual-main/source and the full same-source published-image packet; no status
is inferred from this document. Until then, the previously qualified batch08
remains available for its independent operations on its exact9f bytes.

The following check reads coordinator evidence only. Point AL_MISSION_EVIDENCE
to the verified canonical evidence checkout, distinct from AL_TOOL_CHECKOUT.
A missing/failed gate stops this batch; it changes no operational state.

~~~sh
set -eu
python3 -I -B - "$AL_MISSION_EVIDENCE/docs/production-readiness/round18-continuation.json" <<'PYGATE'
import json, sys
with open(sys.argv[1], encoding='utf-8') as handle:
    record = json.load(handle)
assert record['source']['main'] == '3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22'
assert record['source']['tree'] == '06f7836cabe2eb8832e70e32125ebd8017f15cda'
assert record['headSourceQualified'] is True and record['actualMainQualified'] is True
assert record['publishedArtifactsQualified'] is True
assert record['installationSelected'] is False and record['productionReady'] is False
print('source_and_published_artifacts_accepted_installation_unselected')
PYGATE
~~~

This changes source provenance to3b only. Preserve and reconcile the entire
previous approved monitoring attempt history across9f/older/new fingerprints.
A different source, event, route or state directory is no new send approval.
The direct adapter below compares config/event provenance to the actual3b
executing modules. Keep monitor.expected_source at the actual installed8f
until a deliberately selected rollout is verified. The historical ce04 return
and its six-minute interval are already imported once by the canonical owner;
they are not a new operation or a fresh time receipt.

## Starting facts and custody

- Accepted source is `3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22`, tree
  `06f7836cabe2eb8832e70e32125ebd8017f15cda`, identical to source
  `a22c0ec73e43c9d6a4b97f2ff6b2a96dc71b1c67`. Actual-main CI, WordPress and
  theme qualification passed. App-image publication `47114849568` passed its
  published-image audit for that source. These facts qualify artifacts within
  their reported scope; they do not select an installation.
- Preserve qualification checkout `3bc6f890b90531a81e211cea801b697a6d7a8a2c`
  and ancestor `77fa7f0896311703ee73225bd09ca938785e0f34`. Preserve local,
  unpushed evidence `ce04d76a43d81186e5544c7bc77fd98feab40b60`; its ancestry
  has not been established here. Do not reset, rebase or overwrite either.
- The attributed private read at `2026-12-03T11:08:11Z` reported installed source
  `8f63578deb485a9457522f2b8ff0d4b89bb2c588`, IAM `26.7.4`, schema
  `001`–`006`/`009`–`017`, 15 people, 7 applications, 2 organizations and three
  active existing owner-bootstrap grants. These are dated observations, not
  target counts or proof of no other host activity.
- The accepted activation remains `succeeded`, attempt 1. The consumer's
  historical callback `502` and absent local account remain unresolved. Do not
  requeue activation or recreate its app/client.
- The latest observed backup directory was 30 November. That is neither a full
  provider inventory nor proof of the last successful scheduled capture. The
  11:04–11:10 return reported no backup, restore, mail, installation, WordPress
  change, fixture creation or cleanup.

Use a separate clean checkout of the accepted source for tools. The mission
evidence branch is not a runtime checkout. Confirm both source and tree, a clean
tracked worktree, and no untracked importable files in the operations directory
before execution. Use a protected working directory, unset ambient `PYTHONPATH`,
and do not mix modules copied from qualification or historical releases.

```sh
set -eu
unset PYTHONPATH PYTHONHOME
export PYTHONDONTWRITEBYTECODE=1
AL_TOOL_SOURCE=3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22
AL_TOOL_TREE=06f7836cabe2eb8832e70e32125ebd8017f15cda
test "$(git -C "$AL_TOOL_CHECKOUT" rev-parse HEAD)" = "$AL_TOOL_SOURCE"
test "$(git -C "$AL_TOOL_CHECKOUT" rev-parse 'HEAD^{tree}')" = "$AL_TOOL_TREE"
git -C "$AL_TOOL_CHECKOUT" diff --exit-code HEAD -- infra/operations infra/private-iam
git -C "$AL_TOOL_CHECKOUT" ls-files --others --exclude-standard -- infra/operations infra/private-iam
git -C "$AL_TOOL_CHECKOUT" ls-files --others --ignored --exclude-standard -- infra/operations infra/private-iam
```

Both inventory commands must return no unqualified files, including ignored
importable files. Stop a block at its first failed check or command; later
commands are gated steps, not unconditional recovery from a failed command.
Resolve `AL_TOOL_CHECKOUT` privately;
there is no prescribed installed path. Verify the following full SHA256 values
against the actual executing bytes, not merely the Git object. The canonical
round18 operator inventory contains their source custody; the current round18 continuation record binds its qualification separately from installation.

| Module | SHA256 at accepted source |
|---|---|
| `infra/operations/inspect_offhost.py` | `84ab62850e459b3286ec9c98832444bb44e4478fe177cc56b2c95b168ea6484d` |
| `infra/operations/backup.py` | `498effb609ec2e2ccfd4d686821b421f06393211d1556b9a774da709c8ccd55a` |
| `infra/operations/ops_core.py` | `78fa232b818ad37b0ed9af5fd2a64cf39f4efe9ceddd0c27280346a357e371ad` |
| `infra/operations/s3_store.py` | `77788ebab8ff1b2f56da7f32a9f04ce1e53280aea3f6a185caf51c20856e95d7` |
| `infra/operations/recover_archive.py` | `ac6dc66b18d55a2060a32fd0fc0a2d82f6648500b9915b3820856f5ce8e779d1` |
| `infra/operations/monitor.py` | `457b40f32e13b74f3caa7d5639b5a55a1feb3ab39d5501cdbec76d77a26163da` |
| `infra/private-iam/privileged_mfa.py` | `5c08d3b9c18608a7ca924aad5fa1b565c8c2de7229e740fc5b442048548c477f` |

Dependency closure is `inspect_offhost + ops_core + s3_store` for provider reads;
`backup + ops_core + s3_store` for CMS capture; `recover_archive + ops_core` for
the CMS reader; and `monitor + ops_core` for the direct test. These modules use
Python's standard library. Also qualify actual Python, OpenSSL, PostgreSQL
clients, trusted CA and operating-system permissions on each executing machine.
Database restore additionally needs the matching installed archive format,
engine/app artifacts, protected configuration and isolated runtime custody.
No Python module approval establishes those external prerequisites.

`privileged_mfa.py` targets exactly `26.8.2`. It is **not** compatible with the
observed `26.7.4` simply because both are 26.x. Do not run it against that host,
spoof its version readback or bypass the check. The provider-read, capture and
direct SMTP functions above have no engine-version gate; prove their actual
database/storage/configuration prerequisites separately.

## Resolve existing protected inputs once

Read only the necessary records through the working private route. Reuse the
established sender, recipient, storage destination, credentials and independent
recovery custody. Keep their contents, exact private paths and provider object
names out of public Git and the return transcript.

| Private input / shell variable | Required evidence before its dependent command |
|---|---|
| `AL_INSPECT_LIST_CONFIG` | Existing authorized provider endpoint, region, bucket, role prefixes, read credentials, bounded limits, trusted TLS and a new private output directory. |
| `AL_INSPECT_SELECTED_CONFIG` | Exact IAM/identity/configuration selections and quoted ETags or version IDs from the private inventory; a different new output directory. |
| `AL_BACKUP_CONFIG` | Established capture mechanism and retention scope; protected database service/pass files; PostgreSQL 17 tools; public recipient certificate; protected tmpfs; state directory and exact configuration inventory. |
| `AL_RECOVER_IAM_PLAN`, `AL_RECOVER_IDENTITY_PLAN`, `AL_RECOVER_CONFIGURATION_PLAN` | Matching successful CMS receipt and independently held receipt SHA256, selected ciphertext, matching public certificate, independent private key/passphrase reference, compatible tools and exclusive tmpfs outputs outside every checkout. |
| Restore services, archives and private output directory | Fresh nonpublic targets proven distinct from every live store, matching format/reader, sufficient capacity, least privilege, protected `PGSERVICEFILE`/`PGPASSFILE`, and private logs. |
| `AL_MONITOR_TEST_CONFIG`, `AL_MONITOR_TEST_EVENT` | Existing private approved test handoff; exact recipient/sender/credential reference; fixed test-only event; full prior-submission reconciliation; protected test state/output and matched monitor/core bytes. |

Identify the actual installed Dokploy version, current backup job definitions,
archive/encryption implementation, latest scheduled-run receipts, retention
policy and configuration/control-plane coverage. A historical version or a
directory listing is insufficient. Inspect independent recovery access as well
as backup-host access; recovery must work without AccessLobby login. Inspect
existing timers/cron/Dokploy jobs before using a manual capture; install no
competing schedule. Do not export environment dumps or raw provider responses.

## Independent step: read the existing off-host objects

This step may run on the existing IAM `26.7.4` baseline. The inspector uses
GET/HEAD only; it does not change objects, ACLs, retention, schedules or live
databases. Use the exact config contract in
`docs/runbooks/offhost-object-inspection.md`:
`accesslobby.offhost-object-inspection.v1`, `approved_read_only: true`, existing
storage credentials, roles `iam`/`identity`/`configuration`, explicit limits and
a new absolute private `output_dir` for **each invocation**.

```sh
python3 "$AL_TOOL_CHECKOUT/infra/operations/inspect_offhost.py" list --config "$AL_INSPECT_LIST_CONFIG"
python3 "$AL_TOOL_CHECKOUT/infra/operations/inspect_offhost.py" inspect --config "$AL_INSPECT_SELECTED_CONFIG" --download
```

Do not run both lines blindly: use the first inventory to prepare and verify the
second protected config. The second invocation fully streams and hashes all
selected bytes, binds metadata/ETag/version and checks anonymous denial. An ETag
is not a checksum. A new download hash is not a capture-time checksum. A `404`
privacy probe is uncertainty; only the tool's required `401`/`403` denial passes.
Retained files are named `iam.object`, `identity.object`, `configuration.object`;
their extensions establish no archive format. Missing pages, limits, framing,
digest or privacy failures stop that selection; do not report a partial list as
complete or silently choose a different recovery point.

## Fresh capture: preserve existing recovery points and policy

Select the supported **existing** backup mechanism after version/configuration
readback. Capture both databases and the bounded configuration inventory,
recording separate start/end times, current source/digests, engine, schema,
counts, job/receipt IDs, archive formats, encryption-recipient fingerprint and
independent key custody. Include required session/receipt keyrings, selected
pins and environment/control-plane configuration in the protected inventory;
do not recursively copy unrelated keys or the whole ACME store. Realm JSON
alone does not recover users, events, sessions or identity relationships.

The CMS runner below is a concrete source-backed option only when its existing
approved configuration, format and retention policy have been selected and its
platform prerequisites pass. It has **no** `--no-prune` or dry-run option.
After upload/private-ACL/full-readback verification it always calls retention:
it may DELETE expired own-format objects in the exact environment/kind prefix,
while preserving every nonexpired object and at least the configured newest
verified floor (minimum two). Legacy/manual names are not pruned by this code.
Privately enumerate the exact eligible own-format expired objects through the
supported read-only inventory and existing run/configuration records before
capture; return only a sanitized count and confirmed scope. If none are eligible,
or the established existing policy confirms that bounded expiry deletion,
proceed under the standing operational authorization once the other inputs pass.
No generic renewed approval is needed. Do not silently widen scope, alter
retention, create a new prefix/environment to evade policy, or use an ad hoc
patched wrapper to obtain a new PASS. If policy/scope remains unknown and the
runner may delete recovery points, that exact missing fact blocks this capture
selection. Use a capture-only mode only if the actual existing implementation
already documents and supports it; otherwise continue provider reads and the
approved monitor test while resolving the concrete capture dependency.

```sh
python3 "$AL_TOOL_CHECKOUT/infra/operations/backup.py" --config "$AL_BACKUP_CONFIG" --kind iam
python3 "$AL_TOOL_CHECKOUT/infra/operations/backup.py" --config "$AL_BACKUP_CONFIG" --kind identity
python3 "$AL_TOOL_CHECKOUT/infra/operations/backup.py" --config "$AL_BACKUP_CONFIG" --kind configuration
```

Advance between commands only after inspecting each categorical result and its
protected receipt. A failed retention check after a valid upload is still a
failed run; preserve that object/receipt and investigate instead of creating
another blind capture. The runner advances last-success only on a complete
PASS. Encrypted plaintext work stays on protected tmpfs with qualified swap
handling; the public certificate alone is on the backup host. Never move the
private recovery key there. Each database dump is independently consistent;
these captures are not a distributed atomic pair. Record writer activity and
the actual consistency/quiescence procedure needed for the intended restore.
Do not claim accepted RPO/RTO from proposed timer defaults.

For existing Dokploy/other legacy archives, use that installed version's
supported capture/encryption path and matching reader. Do not feed legacy
objects to the CMS reader, reinterpret a raw downloaded hash as a trusted
receipt, or fabricate operations-format receipts.

## Independent recovery, actual restore and rollback gate

On the established independent recovery machine, fully download the fresh
selected artifacts and compare their bytes to the independently trusted capture
reference. Preserve the original receipt and its trusted SHA256. A receipt hash
anchors the operator's selected evidence; an unsigned receipt does not establish
producer identity. For **own-format successful CMS captures only**, use:

```sh
python3 "$AL_TOOL_CHECKOUT/infra/operations/recover_archive.py" --plan "$AL_RECOVER_IAM_PLAN"
python3 "$AL_TOOL_CHECKOUT/infra/operations/recover_archive.py" --plan "$AL_RECOVER_IDENTITY_PLAN"
python3 "$AL_TOOL_CHECKOUT/infra/operations/recover_archive.py" --plan "$AL_RECOVER_CONFIGURATION_PLAN"
```

Each protected plan uses `accesslobby.cms-recovery-input.v1`; its `source` is the
capture-tool source from the receipt, not a substituted deployed-app source.
Database receipts/readers must satisfy the actual PostgreSQL 17 major/minor
checks. Outputs are new exclusive protected tmpfs paths outside the checkout.
The reader verifies receipt/ciphertext/recipient/authenticated CMS and archive
structure; it expressly reports `databaseRestored: false`,
`genuineLoginVerified: false`, `recoverabilityAccepted: false`. If it reports
`plaintextPublished: true` with a later failure, preserve the authenticated
output privately and reconcile it before cleanup/retry. Never overwrite an
existing output or accept partially decrypted plaintext.

Provision new empty, isolated IAM and identity databases using the already
supported recovery target. Prove their service endpoints/database identities
differ from live and have no public ingress. Keep the live configuration files
untouched; recover configuration to a separate protected inventory and apply it
only to the isolated runtime. Qualify the PostgreSQL client/server versions and
check that both targets are empty before either restore. With those facts
established, the PostgreSQL-custom-archive restore command templates are:

```sh
PGSERVICEFILE="$AL_RESTORE_PGSERVICEFILE" PGPASSFILE="$AL_RESTORE_PGPASSFILE" PGCONNECT_TIMEOUT=10 \
  "$AL_PG_RESTORE" --no-password --exit-on-error --single-transaction --no-owner --no-acl \
  --dbname="service=$AL_RESTORE_IAM_SERVICE" "$AL_IAM_PLAINTEXT_ARCHIVE" \
  >"$AL_PRIVATE_RECOVERY_DIR/iam-restore.log" 2>&1
PGSERVICEFILE="$AL_RESTORE_PGSERVICEFILE" PGPASSFILE="$AL_RESTORE_PGPASSFILE" PGCONNECT_TIMEOUT=10 \
  "$AL_PG_RESTORE" --no-password --exit-on-error --single-transaction --no-owner --no-acl \
  --dbname="service=$AL_RESTORE_IDENTITY_SERVICE" "$AL_IDENTITY_PLAINTEXT_ARCHIVE" \
  >"$AL_PRIVATE_RECOVERY_DIR/identity-restore.log" 2>&1
```

These require the custom archive format; use the actual format's matched reader
for other archives. Do not add `--clean`, restore over an existing store or use
credentials in command arguments. Check each exit status and private log before
continuing. Run matched **current baseline** IAM `26.7.4` and app artifacts
against the restored pair without opening public routes or starting production
workers. Confirm tables/schema/checksums, durable people/provider-subject links,
organizations, applications/client settings, issuer/signing keys, operator
grants and required configuration against each capture inventory. Preserve
legitimate changes after the dated baseline rather than forcing old counts.

Prove genuine fresh Code+PKCE authentication with the established owned
qualification account through the isolated trusted-TLS browser path, with no
cached SSO session or administrator password-setting shortcut. Verify the same
durable person, client/admission and independent local-authorization result.
Record actual restoration/authentication times and recovery access independent
of AccessLobby. Decryption, table counts and a page shell do not prove login.

Before an IAM transition, retain an **untouched pre-upgrade** restored pair and
the actual old immutable pins/configuration. Rehearse the exact candidate on a
separate restored pair, then stop it and prove the old engine/app authenticate
against the untouched rollback pair. Never run `26.7.4` against a database
opened/migrated by `26.8.2`. Coordinate any later live quiescence/worker drain,
fresh corresponding captures and reviewed rollback before promotion. The
GitHub-only `iam-database-recovery-storage.py` harness accepts its own labelled
disposable fixture; it must not be repointed to these live-derived stores or
made to pass by spoofing `CI`/`GITHUB_ACTIONS`.

## Independent step: one already approved monitoring test

This SMTP-path test can proceed before an engine upgrade, backup completion or
native login-monitor acceptance. Resolve the **existing private test handoff**,
recipient and sender/credential reference; no new approval request, recipient,
provider, SMTP policy or outage is needed. Match `monitor.py` and `ops_core.py`
above on the actual executing host. Use the established one-off `deliver_alert`
recipe with a private test-only event and protected test state. Do not run the
whole monitor cycle: unrelated failures could generate additional submissions.
Bind config/event tool provenance to the actually executing accepted source;
reconcile all older-source attempt history before preparing that source-bound
event. A provenance update does not create a new one-send approval.

Before the call, inspect every prior attempt associated with this approval,
including older source/route fingerprints and private ledger/outbox records.
Reuse the handoff's established event/state references. Only a confirmed
never-submitted state permits the single call below. A missing record where an
attempt may have happened, duplicate/unknown/contradictory receipt, known SMTP
ACK, timeout or uncertain acceptance stops resubmission. Do not create a new
outbox, source, route, task or failure fingerprint to evade that history. The
tool's one-hour dedup window is **not** permission for a second approved test.

The following source-isolated adapter consumes, rather than invents, the private
handoff's config/event. Invoke it once after the checks above. Preserve stdout
privately until sanitized; it contains categorical results only.

```sh
python3 -I -B - "$AL_TOOL_CHECKOUT/infra/operations" "$AL_MONITOR_TEST_CONFIG" "$AL_MONITOR_TEST_EVENT" <<'PY'
import hashlib, json, os, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from ops_core import CONTRACT, OpsError, load_config, read_json, task_lock
from monitor import AlertReceiptUnconfirmed, deliver_alert
os.umask(0o077)
try:
    config, event = load_config(sys.argv[2]), read_json(sys.argv[3])
    if (event.get('contract') != CONTRACT or event.get('testOnly') is not True
            or config['source'] != '3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22'
            or event.get('environment') != config['environment']
            or event.get('source') != config['source'] or not event.get('failures')
            or config.get('smtp', {}).get('enabled') is not True
            or config['smtp'].get('approved_destination') is not True):
        raise OpsError('approved_private_test_handoff_required')
    smtp = config['smtp']
    route = {key: smtp.get(key) for key in ['host', 'port', 'username', 'sender', 'recipient']}
    fingerprint = hashlib.sha256(json.dumps({'failures': event['failures'], 'task': event['task'],
        'environment': config['environment'], 'source': config['source'], 'route': route},
        sort_keys=True).encode()).hexdigest()
    destination = Path(config['state_dir']) / 'outbox' / (fingerprint + '.json')
    with task_lock(config['state_dir'], 'approved-monitoring-test'):
        if destination.exists() or destination.is_symlink():
            raise OpsError('prior_test_receipt_requires_private_reconciliation')
        delivery = deliver_alert(config, event)
    print(json.dumps({'testOnly': True, 'delivery': delivery,
        'inboxDeliveryVerified': False, 'humanResponseVerified': False}))
except Exception as error:
    print(json.dumps({'testOnly': True, 'passed': False,
        'error': error.code if isinstance(error, OpsError) else 'private_test_unavailable',
        'smtpAcceptanceObserved': isinstance(error, AlertReceiptUnconfirmed),
        'inboxDeliveryVerified': False, 'humanResponseVerified': False}))
    raise SystemExit(1)
PY
```

No automatic retry follows any failure, even a definite refusal. Reconcile
privately under the existing one-send instruction. Record SMTP acceptance,
actual inbox arrival and an authorized human response as three separate facts;
an outbox write, ACK or recipient silence establishes none of the others.

Native event monitoring remains separate. Read the actual `26.7.4` schema,
restricted query grants, `events_enabled` and effective `LOGIN_ERROR` recording.
Use fixed read-only queries from the matched monitor only after compatibility
is proved. Do not enable recording, broaden permissions or weaken TLS to pass.
Keep `monitor.expected_source` at actual installed `8f63578…` until verified
rollout; `config.source` attributes tool provenance. Timers, external host-loss
monitoring and response acceptance remain unaccepted until actually observed.

## Twelve-package continuation and return

| # | Package | Next bounded action / dependency |
|---|---|---|
| 1 | Operator custody | Reuse the working private route; preserve historical public-route denials. |
| 2 | Runtime/recovery baseline | Read only targeted drift needed for execution; record per-field dates. Matching earlier counts are no global no-activity proof. |
| 3 | Compatible selection | Consume exact qualified images/tools; hold IAM transition for fresh stores/configuration, isolated recovery and rehearsed rollback. No live pin is selected here. |
| 4 | Existing consumer | Inspect original callback failure and exact current route/client privately; continue the supported journey only on selected compatible bytes. Never requeue accepted activation. |
| 5 | Account/native authentication | Execute on selected installed bytes with owned fixtures and existing mail/recovery custody. |
| 6 | Owned sessions/history | Use a fresh owned client/browser with a surviving independent control; preserve real operator sessions. |
| 7 | Organizations/operator actions | Execute current-authority native journeys on the selected installation; read state before uncertain repeat. |
| 8 | WordPress estate | Preserve alpha.9/hybrid/JIT-off/enforced-off, users/mappings/roles/orders and site policies pending a deliberately qualified change. |
| 9 | Private human IAM/recovery | Keep actual engine compatibility explicit; trusted-TLS human MFA/recovery remains blocked, with no automatic enforcement or helper override. |
| 10 | Provider/restore | Provider reads are independent now; format-aware fresh capture, independent recovery and actual isolated fresh login follow the concrete gates above. |
| 11 | Approved monitor test | One direct source-qualified submission after private history checks; no engine-upgrade dependency. Report event-monitoring and delivery/response separately. |
| 12 | Devices/experience | Run available physical installed Android/iOS journeys on selected bytes; retain unperformed profiles as NOT RUN. |

Return a twelve-row `PASS`/`FAIL`/`BLOCKED`/`NOT RUN` table with actual scope,
safe action/job IDs, selected/executing source and images, UTC operation windows,
capture/restore/authentication facts, before/after state, fixture/target
disposition and cleanup. Report provider completeness, format, trusted capture
integrity, decryption, database restore, fresh login, rollback, scheduled runs,
SMTP ACK, inbox arrival and human response separately. On uncertain mutation or
delivery, stop the dependent repeat and inspect state. Preserve live data and
retained recovery evidence. Do not broaden the task to another provider,
upstream IdP, production target, policy/role change or WordPress migration.

Report genuinely new observed UTC intervals to the canonical clock owner;
overlapping agents count once. The 11:04–11:10 Cursor interval is a single
360-second receipt, not time for each package. No host execution, unattended
elapsed time or production acceptance is implied by this document.
