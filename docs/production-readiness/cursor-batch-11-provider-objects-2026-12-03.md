# Cursor batch11 — preserve found objects and continue independent recovery/test work

Continue the existing twelve packages. This supplements batch09/10 using the
already qualified operational source `3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22`,
tree `06f7836cabe2eb8832e70e32125ebd8017f15cda`. Reuse their source/hash/import
custody checks. A new round19 application candidate does not select a live pin
or change these executing tool/source constants. The26.8.2 helper stays refused
against actual26.7.4. Keep qualification57d and reported77fa/3bc/ce04 ancestors;
do not infer independent publication or create another activation attempt.

## Preserve each observation at its actual scope

- The11:59 stored-prefix selection remains failed on9f. The16:23 backup-row
  app-name selection remains empty on3b. Neither is overwritten by later work.
- The installed writer reportedly resolves compose through findComposeByBackupId
  and combines its parent name, service name, slash-trimmed stored prefix and
  timestamped.sql.gz name. Destination endpoint/region/bucket match the prior
  read; do not broaden to an account/bucket-root search.
- Actual compose-parent folder listings at16:27:12–16:27:13 found30 current
  objects per database job. Both selected versions matched listing metadata and
  conditional full reads returned94,185 and18,610 bytes. Observed read hashes
  are post-read observations, not independently trusted capture references.
- Anonymous400 left privacy unconfirmed. The strict inspector refused both
  results and removed temporary/retained downloads. Do not patch statuses,
  fabricate receipts, reuse pending files or call that inspection PASS.
- Success-line logs are evidence that the dump-to-upload pipeline avoided its
  failure branch. They expose no numeric exit, object binding, checksum or
  upload receipt; do not infer those fields or each pipeline stage's success.
- The configuration/web-server job remains uninspected. Both database containers
  report PostgreSQL/pg_dump17.11 on the observed immutable image. Missing host
  pg_dump does not establish failure of that actual container mechanism.

## Bounded anonymous-response diagnosis, without retaining object bodies

Use the existing private selected-object configuration containing exactly the
already observed IAM and identity keys and version IDs. Preserve the original
configuration/report; choose a new private output path only for validation of
this separate diagnostic. No destination/prefix/key/version changes are allowed.
The existing ReadOnlyStore closes anonymous requests immediately after headers.
This diagnostic removes Range only; it is at most four unsigned GETs to the same
two selected version/current-key forms, with no consumed or retained body.

~~~sh
set -eu
python3 -I -B - "$AL_TOOL_CHECKOUT/infra/operations" "$AL_INSPECT_SELECTED_CONFIG" "$AL_ANONYMOUS_DIAGNOSTIC_OUTPUT" <<'PYPROBE'
import json, sys
sys.path.insert(0, sys.argv[1])
from inspect_offhost import private_json, validate
from ops_core import OpsError, absolute_timeout
observations = []
error_code = None
try:
    config = {**private_json(sys.argv[2]), 'output_dir': sys.argv[3]}
    if {item['role'] for item in config['roles']} != {'iam', 'identity'} or len(config['roles']) != 2:
        raise OpsError('existing_two_role_selection_required')
    for item in config['roles']:
        if not item.get('selection', {}).get('version_id'):
            raise OpsError('existing_selected_version_required')
    store, _ = validate(config, 'inspect')
    with absolute_timeout(min(120, config['limits']['total_timeout_seconds'])):
        for item in config['roles']:
            selected = item['selection']
            for form, query in [('selected_version', {'versionId': selected['version_id']}),
                                ('current_key', {})]:
                body, meta, digest, count = store._request(
                    'GET', selected['key'], query=query, headers={}, anonymous=True)
                if body or count:
                    raise OpsError('anonymous_body_consumption_refused')
                status = meta['status']
                observations.append({'role': item['role'], 'form': form, 'status': status,
                    'accessDeniedObserved': status in {401, 403},
                    'anonymousReadAllowed': status in {200, 206}})
except OpsError as error:
    error_code = error.code
except (Exception, KeyboardInterrupt):
    error_code = 'anonymous_diagnostic_unavailable'
print(json.dumps({'contract': 'accesslobby.anonymous-exact-object-diagnostic.v1',
    'scope': 'four existing version/current GET forms without Range; headers only',
    'observations': observations, 'error': error_code, 'bodiesRetained': False,
    'originalInspectorResultChanged': False, 'recoverabilityAccepted': False}))
raise SystemExit(1 if error_code else 0)
PYPROBE
~~~

Record400/404 as unconfirmed,200/206 as observed anonymous read access, and only
401/403 as denial at the exact observed form/time. A new403 is separate evidence,
not a universal ACL proof or retroactive inspector PASS. Unknown cause stays
unknown; do not claim Range caused the original400 without actual comparison.
If any required privacy/custody check remains unconfirmed, preserve the failure
and stop dependent download/restore selection. Continue the independent mail
test when its own inputs pass.

## Fresh capture references and actual-format investigative restore

Inspect only the native job's recorded output/archive path, metadata or receipt
to find an actual producer-to-object binding. A stable existing producer-retained
archive can be independently hashed. A supported manual capture can proceed
within existing policy when its actual execution and produced object are bound;
retain real native exit semantics and writer activity/consistency facts. Do not
invent a key/checksum from timestamps or33 done rows, alter retention/keep30,
patch the installed writer, install a competing job or force a new CMS format.

If the native writer exposes neither producer bytes nor an attested checksum,
record that exact gap. A later post-upload full-read hash may supplement a
separately trusted native run-to-object reference; keep its post-upload provenance.
It is not a capture-time or producer-attested checksum. Do not silently require
an unavailable historical field as a precondition to every useful investigation.

After privacy/protected-byte custody passes, an investigative isolated restore
can establish behavior of the exact version-pinned observed snapshot while the
capture-integrity limitation remains open. Confirm actual gzip signature, full
CRC/trailer and bounded decompression into new exclusive protected RAM. A.sql.gz
extension alone establishes no format/encryption/CMS fact. Confirm actual plain
PostgreSQL SQL and producer flags, including CREATE DATABASE or connection
directives, before selecting the reader. Do not rewrite SQL to hide a mismatch.

For confirmed plain SQL, use matched17.11 psql against a new empty nonpublic
target demonstrably distinct from every live database. Preserve the complete
private SQL and protected service/password references. The conditional template
is psql -X --no-password --set=ON_ERROR_STOP=1 --single-transaction
--dbname=service=ISOLATED_SERVICE --file=PRIVATE_VALIDATED_SQL. It is not the
pg_restore custom-archive or CMS reader. Do not apply this template blindly to
database-creating scripts or encrypted/custom archives; select the actual format's
supported isolated procedure. Record every actual restore result and private log.

Run baseline26.7.4/app artifacts against the isolated pair with production
workers/public ingress disabled. Verify durable identity/provider links,
organizations, apps/client/issuer/signing configuration and operator grants,
then genuine fresh trusted-TLS Code+PKCE login with the established owned person.
Label this investigative restored-snapshot proof until fresh corresponding
captures/configuration, capture provenance, untouched rollback and genuine
recovery gates pass. Do not call table counts, decryption, one old snapshot or
a page shell complete recovery or accepted RPO/RTO.

## The missing private monitoring inputs are now supplied

The coordinator restored the exact8799-byte version4 handoff and supplied
AccessLobby_Private_Monitoring_Handoff_2026-12-03.zip privately to the owner.
Bundle SHA256:6458672e92d724811acc4556a30541defe1c01d4f6c4fc6192d527863fd30bec.
Obtain that private owner artifact outside every checkout. Its manifest contains
the already approved recipient and concrete durable test paths; credentials
are intentionally absent. Preserve it privately. Do not request renewed generic
recipient/path approval or place recipient/path values in Git or public returns.

Use its current manifest and batch09 adapter; the enclosed older version4 recipe
is historical and must not be executed. Reconcile the full same-approval history
across all actors/sources/routes/outboxes/provider records. Only affirmative
never-submitted custody permits first exclusive0700/0600 preparation; preserve
any discovered existing event/state, known ACK or uncertainty. Resolve existing
SMTP sender/provider/login/password-file reference without rewriting realm SMTP.
Run the already approved direct adapter once; no timer/full cycle/second test.
Keep SMTP acceptance, inbox arrival and human response separate. Missing CMS,
host pg_dump or full monitor configuration is not a direct-delivery prerequisite.

## Independent existing-consumer diagnosis

The historical502 does not need to wait for an engine upgrade or backup to be
diagnosed read-only. Through existing custody, bind the current consumer's exact
container/image/source, listener/health and approved proxy upstream/route. Inspect
the existing callback execution's categorical application/proxy logs privately
to distinguish a proxy/upstream502 from a consumer-generated identity/token
failure. Compare current issuer/discovery, client/audience, exact callback URL
and API destination against the existing accepted application and activation
records. Keep credentials, tokens, callback code/state/query and private endpoints
out of the return. Do not replay an old authorization code, submit a new login,
requeue activation9057 or recreate the client to obtain diagnostic evidence.

Return the actual failing layer and supported correction only if established;
otherwise retain unknown cause. A source logout correction is not a diagnosis
of that deployed502. Any actual installation or signed-in acceptance still uses
the deliberately selected compatible artifact and its existing rollout gates.

Return all twelve packages with exact executing source/hash custody, safe
action/receipt IDs and truly new UTC intervals. Counts retain their original
dates unless reread. Do not requeue activation9057 or substitute local fixtures
for deployed callback502, installed WordPress, human IAM or physical devices.
Production remains NO_GO.
