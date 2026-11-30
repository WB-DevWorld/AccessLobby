# Inspect existing off-host backup objects

This operator tool lists and reads opaque objects through the existing approved S3-compatible destination. It sends only GET and HEAD requests. It does not change objects, ACLs, retention, Dokploy schedules, passwords, keys or live databases.

An inspection result is evidence of observed objects and downloaded bytes. It does not establish successful scheduled capture, the archive/encryption format, original capture integrity, corresponding database snapshots or recoverability. Use the actual installed Dokploy version and its matching reader for later isolated restore. Do not pass legacy objects to the CMS backup/decryption/retention tools.

## Prepare private input

Read the existing destination and credential references through the approved private operator route. Use its real endpoint, region, bucket and exact approved prefixes. No new account, provider, alias or credential rotation is needed.

The protected JSON configuration and credentials must be regular nonsymlink files, owned by root or the current operator, with no group/other permission. Parent directories must also be protected; root-owned sticky temporary ancestors are allowed. Use a private editor or the established secret mechanism. Keep values out of Git, shell history, screenshots and chat.

The credential JSON uses the existing operations shape:

```json
{"access_key":"EXISTING-PRIVATE-VALUE","secret_key":"EXISTING-PRIVATE-VALUE"}
```

An existing temporary credential may additionally supply `session_token`. The endpoint must be HTTPS with certificate verification. A protected `ca_file` is optional for an already approved private CA; there is no insecure-TLS switch or redirect following.

Example configuration shape — replace all destination details privately:

```json
{
  "contract": "accesslobby.offhost-object-inspection.v1",
  "approved_read_only": true,
  "storage": {
    "endpoint": "https://existing-storage.example.invalid",
    "region": "existing-region",
    "bucket": "existing-bucket",
    "credentials_file": "/private/operations/existing-s3-credentials.json"
  },
  "roles": [
    {"role": "iam", "prefix": "existing-iam-prefix/"},
    {"role": "identity", "prefix": "existing-identity-prefix/"},
    {"role": "configuration", "prefix": "existing-control-prefix/"}
  ],
  "limits": {
    "max_objects_per_role": 100,
    "max_pages_per_role": 5,
    "max_object_bytes": 2147483648,
    "max_total_bytes": 6442450944,
    "request_timeout_seconds": 60,
    "total_timeout_seconds": 600
  },
  "output_dir": "/private/operations/new-listing-run"
}
```

Use one to three distinct role labels from `iam`, `identity` and `configuration`. Prefixes have literal S3 prefix semantics; include the trailing slash when the approved scope is a folder. The destination needs only scoped listing and object reads, including version reads when explicitly selected. No write or ACL permission is required by this tool.

`output_dir` must not exist. Its parent must already be private. The tool creates the directory with mode0700 and files with mode0600. It refuses reuse or symlink replacement. The configured path is never printed; the operator already has it in the private configuration.

## List, then select exact objects

```sh
python3 infra/operations/inspect_offhost.py list --config /private/operations/inspection.json
```

`inventory.private.json` contains the real keys, ETags and metadata; keep it private. `report.json` and stdout contain bounded role/count/size/time observations and fixed errors, without the bucket, keys, endpoint, credentials or private paths. Run-specific opaque handles map back through the private inventory.

The tool lists current keys. It does not enumerate deleted historical versions. An empty prefix, incomplete pagination, duplicate or out-of-prefix response fails rather than becoming a healthy zero. Listing controls and each object's key, ETag, size and timestamp must each have one scalar XML value; duplicate or nested values are refused instead of choosing the first value.

For full inspection, use another new `output_dir` and add a selection for each role:

```json
{
  "role": "iam",
  "prefix": "existing-iam-prefix/",
  "selection": {
    "key": "existing-iam-prefix/exact-existing-object",
    "expected_etag": "\"EXACT-ETAG-FROM-PRIVATE-INVENTORY\""
  }
}
```

Copy the ETag exactly, including its quotes. It is an opaque conditional-read validator, not an MD5 or original backup checksum. An optional known `version_id` pins a selected version of a currently listed key; it can differ from the current listed version. Without that option, the tool uses the HEAD-observed version when available. Otherwise it requires matching conditional-read metadata and a final HEAD. Changed versions, ETags, sizes, timestamps, failed preconditions or truncation fail inspection.

```sh
python3 infra/operations/inspect_offhost.py inspect --config /private/operations/inspection.json
```

This performs a full authenticated streaming GET for each selection and computes `downloadedObjectSha256`; bytes are discarded by default. Separate anonymous GETs request only byte0 and close without consuming a possibly public response. When a version is pinned, one probe targets that version and another targets the same current key without `versionId`; an unversioned selection needs only the current-key probe. These probes have no ETag condition, so an older selected ETag cannot obscure a publicly readable current object. Version-specific and current-key S3 read permissions can differ.

`anonymousGetStatus` records the selected-object request and `anonymousCurrentKeyGetStatus` records the current-key request. `anonymousAccessDeniedObserved` is true only when both return401/403. Successful anonymous reads fail;404 and other uncertain statuses also fail, including when the selected version was denied. These observations do not certify universal bucket/object ACL privacy.

If an independently retained capture checksum really exists, selection may additionally include both `trusted_capture_sha256` and `trusted_capture_reference`. The tool compares that supplied value with downloaded bytes but cannot authenticate its provenance: `captureChecksumProvenanceVerified` remains false. Do not relabel a new download hash or ETag as capture-time evidence.

## Retain private bytes when needed

```sh
python3 infra/operations/inspect_offhost.py inspect --config /private/operations/inspection.json --download
```

Successful individual reads publish `iam.object`, `identity.object` or `configuration.object` atomically without replacing existing files. The extension makes no archive/encryption assertion. Pending or refused downloads are removed. Space is checked before download and a16MiB reserve is rechecked while streaming. Earlier successful role observations/files can remain if another independent role fails; the overall result still fails. A timeout stops the bounded operation.

These objects must remain private. Determine the actual legacy format, independently usable key custody and capture intervals before selecting a supported restore reader. Restore only to separate nonpublic stores. A complete IAM/identity recovery still requires inventory/link/client continuity and genuine authentication against the restored pair. Control-plane recovery is separate. This tool never performs those steps or writes a successful backup/monitoring receipt.

## Qualification interface

```sh
python3 -m unittest discover -s infra/operations -p test_inspect_offhost.py -v
python3 infra/operations/ci_offhost_inspection.py --output /private/new-fixture-parent/report.json
```

The fixture parent must already be mode0700 and the report must be new. The fixture uses a local trusted TLS server, actual streamed requests and the preexisting independent SigV4 verifier, plus wrong-signature, TLS, mutation, truncation, privacy and no-write controls. Its typed result explicitly leaves the actual existing provider, legacy decryption and scheduled recovery NOT RUN. It uses no existing destination or real credentials.

Protocol references: [GetObject conditional/version reads](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html) and [ListObjectsV2](https://docs.aws.amazon.com/AmazonS3/latest/API/API_ListObjectsV2.html).
