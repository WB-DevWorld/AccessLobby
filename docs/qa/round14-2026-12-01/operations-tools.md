# Round14 protected observations and authenticated archive reading

T11 adds `infra/operations/inspect_deployment.py`. T12 adds
`infra/operations/recover_archive.py`. They use the neighboring `ops_core.py`;
fetch and verify the exact qualified tool inventory before copying them to an
operator host. Neither tool deploys, restores a database, changes IAM, accesses
an object store, installs a schedule or sends mail.

## Deployment observations and drift

Run:

```sh
python3 /opt/accesslobby-operations/inspect_deployment.py --plan /root/private/deployment-plan.json
```

The plan, supplied pins and supplied qualified-package JSON must be protected
regular files, mode0600, under protected ancestors. The Docker executable must
be an actual protected regular executable. The output must be a new file under
a mode0700 protected directory outside the checkout. It is published mode0600
only after the complete observation/comparison JSON has been serialized.

Plan shape (replace every placeholder privately; this is not a rollout choice):

```json
{
  "contract": "accesslobby.deployment-inspection-input.v1",
  "qualified_package": "/root/private/qualified-package.json",
  "docker": "/usr/bin/docker",
  "main_project": "ACTUAL_MAIN_PROJECT",
  "consumer_project": "ACTUAL_SEPARATE_CONSUMER_PROJECT",
  "components": {
    "api": {"selection": "candidate"},
    "web": {"selection": "candidate"},
    "iam": {"selection": "preserve", "expected_image": "EXACT_OBSERVED_IAM_REFERENCE"},
    "iam-gateway": {"selection": "preserve", "expected_image": "EXACT_OBSERVED_GATEWAY_REFERENCE"},
    "reference-consumer": {"selection": "preserve", "expected_image": "EXACT_OBSERVED_CONSUMER_REFERENCE"}
  },
  "durable_pins": "/root/private/supplied-pins.json",
  "output": "/root/private/new-deployment-observation.json"
}
```

Every component needs an explicit choice. Candidate references and runtime
manifest/config identities come from the supplied qualified package's `source`,
`tree`, `published` and `imageIdentities` projection. Candidate references must
be exact role-bound AccessLobby GHCR digests for linux/amd64. A package file is
an operator-supplied trust input: the collector does not independently establish
its original CI/GitHub qualification.

Preserve mode records an explicit existing reference without requiring the new
IAM/consumer image. If API/web are preserved, also supply `expected_source` as
their actual full40character revision. An existing upstream tag may be observed
in preserve mode; `preservedRegistryDigestPinned:false` and
`preservedRuntimeIdentityVerified:false` prevent a tag comparison from becoming
immutable-release proof. The collector does not resolve a moving tag or choose
an upgrade. All-preserve plans can compare the independently recorded baseline;
candidate plans can show expected drift before any separately authorized rollout.

The private pin projection is:

```json
{
  "contract": "accesslobby.supplied-deployment-pins.v1",
  "provenance": "operator-supplied-private-file",
  "images": {
    "api": "EXACT_API_REFERENCE",
    "web": "EXACT_WEB_REFERENCE",
    "iam": "EXACT_IAM_REFERENCE",
    "iam-gateway": "EXACT_GATEWAY_REFERENCE",
    "reference-consumer": "EXACT_CONSUMER_REFERENCE"
  },
  "sources": {"api": "FULL_API_SOURCE_SHA", "web": "FULL_WEB_SOURCE_SHA"}
}
```

Obtain those facts through the actual existing supported protected mechanism.
The collector cannot attest that a supplied file was read from Dokploy's
encrypted durable store. Its `durableStateReadbackAccepted:false` always remains
false. No hypothetical Dokploy adapter or direct database query is present.

Only fixed Docker container-list, container-inspect and image-inspect commands
run. Projections contain role/project labels, image reference/ID, process state,
start/restart observations and platform. API/web source inspection emits only
the exact `GIT_SHA` variable; the complete environment is never returned.
Container identity/start/restart projections are repeated before accepting each
component. Collection has a120second wall deadline, per-command bounds and a
recorded start/completion window. It remains a multi-read observation:
`observationsAtomic:false` is explicit.

The actual Docker ID may match the qualified platform-child manifest on a
containerd daemon, or the qualified config digest on a classic daemon. These
are reported separately. `configBytesReadBack:false` remains false: an ID
comparison and a supplied manifest binding are not a raw config-byte download.
No OCI source label is invented when one is absent.

Exit0 means the selected observations match the supplied comparison facts.
Exit1 means drift/refusal. The protected report retains role-specific reasons;
stdout remains categorical. `deploymentAccepted`, `hostRolloutAccepted`,
`sourceSelectionMade`, `liveChanges` and `productionReady` remain false even on
a matching comparison. Keep the existing topology inspector, public preflight,
schema/TLS/secret readback and real affected journeys as separate requirements.

## Authenticated own-format archive extraction

Run:

```sh
python3 /opt/accesslobby-operations/recover_archive.py --plan /root/private/recovery-plan.json
```

This accepts the current `accesslobby.operations.v1` backup receipt and its
single-recipient CMS AuthEnvelopedData/AES256-GCM archive. It deliberately
rejects legacy Dokploy receipt/format guesses. Continue using the opaque
off-host inspector and the actual matching legacy reader for older formats.

```json
{
  "contract": "accesslobby.cms-recovery-input.v1",
  "receipt": "/root/private/trusted-capture-receipt.json",
  "receipt_sha256": "INDEPENDENTLY_HELD_RECEIPT_SHA256",
  "ciphertext": "/root/private/exact-downloaded-archive.cms",
  "certificate": "/root/private/original-encryption-recipient.pem",
  "private_key": "/root/private/independently-held-recipient.key",
  "source": "FULL_CAPTURE_SOURCE_SHA",
  "environment": "ACTUAL_CAPTURE_ENVIRONMENT",
  "kind": "identity",
  "output": "/dev/shm/private-recovery/new-identity.dump",
  "openssl": "/usr/bin/openssl",
  "pg_restore": "/usr/lib/postgresql/17/bin/pg_restore",
  "max_ciphertext_bytes": 268435456,
  "max_plaintext_bytes": 268435456
}
```

The receipt SHA must come from independent trusted custody. Hashing an
untrusted receipt stored beside an untrusted ciphertext does not establish
capture provenance. The CLI compares that supplied anchor; it explicitly leaves
`producerAuthenticityEstablished:false` because receipts are not signed producer
attestations. It matches the expected role, environment, source, successful
capture, capture-window bounds, object-name identity, ciphertext length/SHA and
original recipient-file SHA before decryption.

The public certificate must be the exact original bytes named by that receipt;
reissuing or re-encoding a certificate is not an automatic substitution. Its
original private key must be available independently of AccessLobby sign-in.
Expired certificate dates do not by themselves destroy historical recovery;
matching RSA recipient/key custody and authenticated decryption still apply.
For an already encrypted private key, optional `key_passphrase_file` names a
mode0600 file containing one line, with at most one final LF. No passphrase
value enters arguments, environment, logs or stdout.

The plaintext destination must be new and under an already protected mode0700
tmpfs directory. Ciphertext/key/certificate snapshots and OpenSSL's provisional
plaintext remain in a private temporary child there. Space must cover the
ciphertext, declared plaintext cap and a16MiB reserve. Adjust bounds only to the
real archive and available RAM; the maximum supported bound is20GiB. No existing
output, symlink or unsafe ancestor is overwritten. Total execution is bounded
to900seconds, with separate subprocess/output/file-size limits.

The real OpenSSL process must finish successfully before a plaintext is
validated or published. DER field positions, a single recipient, AES256-GCM,
nonce/tag bounds and complete outer length are checked, rather than finding an
algorithm substring somewhere in ciphertext. Wrong key/tag, changed input,
length/hash/recipient mismatch or archive refusal removes provisional files.

Database output needs an actual `pg_restore` from the same or a newer
PostgreSQL17 minor than the receipt's server version. The reader runs only
`--version` and `--list`; it connects to no database. A `PGDMP` prefix alone
cannot pass. Configuration output is an uncompressed, complete tar of at most
32regular source-format labels with bounded sizes/modes/metadata. Links,
directories, path traversal, duplicates, extended headers, truncation and
nonzero trailing material refuse. It does not extract configuration members
onto a host.

After authentication and format validation, plaintext is published atomically
as a new mode0600 file. A rare follow-up failure after publication reports
`passed:false, plaintextPublished:true`; that known authenticated output must
not be described as absent or blindly replaced. Inspect the private result
before repeating anything.

A successful extraction still reports `databaseRestored`, `genuineLoginVerified`,
`scheduledExecutionVerified`, `correspondingStoresAtomic`, `legacyArchiveAccepted`,
`recoverabilityAccepted` and `productionReady` as false. A trusted receipt's role
is not an independently restored schema/inventory. Actual corresponding-store
restore, native IAM login, control-plane/key recovery, capture consistency and
measured provider recovery remain separate protected work.

## Qualification scope

The local focused suites cover actual OpenSSL round-trip/tamper/key/format and
private-file/publish failures plus baseline comparison/custody and CI guard
controls. The complete operations suite has110passing tests with no skips.
`operations-native-read-evidence.json` records the additional actual disposable
PostgreSQL17.12 custom-dump/list/extraction and malformed-archive refusal proof.
It does not establish native IAM, real-provider or host recovery.

The existing required PG17.11 CI rehearsal now exercises two authenticated
reader extractions before its original two isolated restores. Original dump,
inventory, restore, event-policy and cleanup checks remain. Actual results from
that required run must be consumed; local17.12 is not substituted for it.

`ci_deployment_inspection.py` is a GitHub-hosted-only fixture after the actual
published five-image audit. It uses exact published references in five owned
inert, no-network, read-only containers; checks matching, durable/source drift,
runtime identity, invalid platform/repository and preserved-scope behavior;
and validates ownership before cleanup. Its separate artifact is
`artifacts/deployment-inspection/report.json`. This local environment has no
Docker; that actual fixture result is still required and is not inferred from
mocked comparison controls. The original published audit artifact is unchanged.

No live SSH, SMTP, provider, timer, deployment, policy/grant or WordPress action
was performed by these source tasks. The committed f724ec3 pre-SMTP blocker is
unchanged. Cursor retains the serialized protected-host work.
