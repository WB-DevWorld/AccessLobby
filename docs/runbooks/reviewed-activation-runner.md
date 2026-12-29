# Run one reviewed activation privately

> **Since 17 December 2026 ([ADR 034](../adr/034-activation-from-the-operator-console.md)), queued jobs normally run automatically.** The `activation-worker` service picks them up within about 15 seconds when the worker has its credential (every deploy makes one unless `ACTIVATION_WORKER_ENABLED=false`) and automatic activation is on at `/admin/activations`. Use this manual runner only when that worker cannot be used. **Turn automatic activation off in the console first** and wait until its status reads Off: the runner's serialized-execution acknowledgement requires that no other worker can act.

`infra/scripts/run-reviewed-activation.mjs` consumes one explicitly selected,
already queued activation job. It supplies the existing worker with a temporary
IAM credential instead of requiring a permanent `IAM_PROVISIONING_TOKEN` on the
API service. This tool creates no review, queue entry, realm, publisher account
or replacement application. It never repairs registry state through SQL.

The tool is implementation, not recorded live acceptance. Qualify each native
profile before use. A passing unit test, preflight, queue operation or health
response does not establish activation or production readiness.

## Select the actual runtime

Read the running IAM version from private native `/admin/serverinfo` and the API
image identity from the container/deployment manager. Do not infer either from
the web build or `/health/ready`. Select one of these supported profiles:

| Profile | Native IAM | Exact helper source | Helper SHA-256 |
|---|---|---|---|
| `legacy` | `26.7.4` | `8f63578deb485a9457522f2b8ff0d4b89bb2c588` | `09763070a9b773668fd03ed97afe6aca1effafd95b1b16dca688336f5c2b4c13` |
| `selected` | `26.8.2` | `00f143a5683b5d70073ef3c2b0badd87951b82b1` | `27e4b38b20294b186e9eec99db04d93498923a0c76055adf30a395df8a88170a` |

The compiled worker SHA-256 is
`ecde548e8472f7195c977da282774e9f4c56250835a19c121cc856a7a615565a`;
the compiled provisioner SHA-256 is
`ecef6d84ef3f97cd07c95cda0e6b22e96661d034d18447b1f04c0589a7cd41db`
(since migration `097`: an app of a suspended organization is refused,
[ORG-003](../handoff/decisions/ORG-003.md)). The runner still accepts three earlier
builds: `66b9923d…`, since 14 December 2026, for releases installed before `097`;
`1c45e80b…`, compiled from main between `2e9f5c5` and limited tokens (SCO-001), and
`129cca64…`, for the reviewed 28–30 November fixture images. An app registered by
either of the last two is limited at the next `iam-config` run. Any other
provisioner is refused.
These were derived with the repository's pinned compiler and independently
matched against a local compiled tree. The native driver must match the bytes
inside the actual immutable images before that profile is accepted. A source
TypeScript hash is not a compiled JavaScript hash. CI runs
`infra/scripts/check-activation-pins.mjs` after every build and fails when either
compiled file no longer matches its pin.

The legacy helper temporarily receives three realm client-management roles.
The selected helper also needs `manage-realm` and the native administrative API
audience for its protocol-mapper operations. These are substantial temporary
realm powers, not an IAM-enforced one-client boundary. The runner constrains its
own selected worker invocation; the unpredictable temporary client is deleted
in `finally` and absence is independently read back. No connected application
receives these powers.

## Protected inputs and session custody

Run in a private one-off container using the selected immutable API artifact,
its installed `pg` and `jose`, and its protected database/IAM network. Mount the
new runner and the exact matching `private-client-token.mjs` read-only at
`/app/infra/scripts`. Do not replace the running application image to use the
tool. Keep `/app/apps/api` and the operator-code mount read-only.

Provide a root/operator-owned directory with mode `0700`. Its three input files
must be regular files, owned by the process's effective UID, with mode `0600`
and no symlink components or writable non-sticky ancestors. An existing path
under a mode-`0777` non-sticky directory is refused. Do not change a shared
hosting directory's permissions merely to obtain a pass; use a protected path.

1. `database-url`: the existing identity-database connection URI, written
   through its approved private access route. It never appears in arguments.
2. `admin-session.json`: a fresh full native `admin-cli` master-realm session acquired
   through the approved private authentication route. Do not paste tokens,
   passwords, refresh tokens or session files into chat, Git or evidence.
3. `activation-config.json`: the configuration below, also protected.

The signed access token must contain both `sub` and `sid`. A lightweight native
token without these claims is refused. This tool never changes the live master
client's token mode. The native CI driver explicitly requests full tokens in
its owned disposable IAM, and that fixture configuration is not evidence that
the existing live administrator has a conforming token.

The session envelope has exactly these keys for a session owned by this job:

```json
{
  "contract": "accesslobby.private-iam-admin-session.v1",
  "access_token": "<private signed access token>",
  "refresh_token": "<private native refresh token>"
}
```

Set custody to `owned` only for a newly acquired session dedicated to this
operation. Its access token is checked against native JWKS and the expected
master issuer. Refresh-token claims are an unverified rejection prefilter;
native refresh validation and cryptographically verified returned access
tokens establish authority. All refreshes must retain the original signed
subject and session ID. The runner refreshes this same owned session when
needed for exact private administrative requests and ends it in `finally`.
It checks native refresh denial after logout. This does not claim immediate
revocation of every previously issued JWT.

For a borrowed session use custody `borrowed` and omit `refresh_token` entirely.
The runner neither refreshes nor logs out a borrowed session. Execute requires
at least 480 seconds of remaining lifetime: a conservative allowance for
setup, the worker's five-minute lease, and independent readback/cleanup.
Ordinary 60-second master access tokens therefore support borrowed read-only
preflight, not borrowed execution. Use a dedicated owned session for execution;
do not lengthen IAM token lifetimes to pass this check. The temporary worker
credential remains independently limited to 90 seconds without refresh.

Example protected configuration; replace the issuer with the verified existing
issuer while retaining its exact realm path:

```json
{
  "contract": "accesslobby.reviewed-activation-runner.v1",
  "profile": "legacy",
  "issuer": "https://<existing-iam-host>/realms/accesslobby-first-party",
  "internalBase": "http://iam:8080",
  "apiRoot": "/app/apps/api",
  "helperFile": "/app/infra/scripts/private-client-token.mjs",
  "databaseUrlFile": "/run/operator/database-url",
  "adminSessionFile": "/run/operator/admin-session.json",
  "adminSessionCustody": "owned",
  "environment": "existing"
}
```

No public route, environment-variable credential, new long-lived IAM client or
public administration exposure is needed. This runner does not acquire an
administrator's password, transfer browser cookies or bypass MFA. If a native
session cannot be acquired through the approved private route, that concrete
input is still required.

## Preflight, then explicitly execute

From the private container, run the default read-only preflight with the exact
existing job UUID. The example refers to the accepted queued job; first confirm
its present state rather than creating another job:

```sh
node /app/infra/scripts/run-reviewed-activation.mjs \
  --config /run/operator/activation-config.json \
  --job 9057fab6-36be-4ece-a58b-85fd8666f72b \
  --observed-attempt 0
```

Preflight checks protected inputs, exact helper and compiled bytes, signed
administrator authentication, actual engine version, database connectivity and
the selected job's read-only state. It performs no refresh, lease acquisition,
DNS proof, IAM write or activation. `passed:true` with `mode:preflight` means
those observations succeeded. It does not mean the current authority and DNS
have passed the worker. Close any newly acquired dedicated session through its
private owner if no execution follows; preflight does not end it.

Execute requires the same explicitly selected UUID, an explicit observed
attempt, `--execute`, and `--acknowledge-serialized-execution`:

```sh
node /app/infra/scripts/run-reviewed-activation.mjs \
  --config /run/operator/activation-config.json \
  --job 9057fab6-36be-4ece-a58b-85fd8666f72b \
  --observed-attempt 0 --execute --acknowledge-serialized-execution
```

Before acknowledging, the operator must establish an exclusive worker window
across every approved activation/retry path and retain it through execution and
cleanup. This includes independent worker processes and lease recovery. The
argument records that operational precondition; it neither acquires a lock nor
verifies exclusion. The observed attempt is compared with an early read-only
snapshot. The pinned worker does not atomically compare that value when claiming
the job. A concurrent claim, failed attempt and governed requeue could therefore
advance it between observation and claim. Do not use this tool while another
worker or retry path can act. A local lock would not constrain independent
workers, so none is presented as a substitute. Atomic attempt fencing would
require a separately reviewed runtime change and native requalification.

The pinned helper uses native JWT/JWKS checks. `runActivationJob` uses its
default real DNS lookup, current owner/requester/reviewer state and generation
checks, approved configuration, native client readback and atomic registry/job
commit. A browser session expiring after enqueue does not by itself stale a
job; current authority and its recorded generations govern execution.

There is no `--next`, implicit batch, retry, enqueue or force operation. A
running, failed, changed-attempt, changed-authority or otherwise refused job
requires diagnosis and the existing governed retry/review workflow when
appropriate. Do not rewrite its status or generations in SQL.

## Interpret the result and clean up

The sole stdout line is typed JSON with contract
`accesslobby.reviewed-activation-result.v1`. It includes mode, selected profile,
fixed phase, observed engine version, job status/attempt, activation commit,
native client readback, signed scoped lifetime, temporary-client cleanup,
owned-session cleanup and database-pool closure. It omits tokens, subject IDs,
session IDs, connection URIs and arbitrary exception messages.

`attemptCheck:"read_only_snapshot"`, `attemptSnapshotMatched`, and
`serializedExecutionAcknowledged` describe observations and the operator's
acknowledgement. `atomicAttemptFence:false` and
`concurrentWorkersExcludedByTool:false` remain explicit even after success.
They must not be reported as a concurrency guarantee.

Success requires the selected job to be committed, its registry application to
be active, exact native client readback, temporary-client absence, owned-session
ending where applicable, and pool closure. A previously committed job is read
back without rerunning the worker or creating another temporary client.

If activation committed but cleanup failed, the result retains
`activationCommitted:true`, exits nonzero, and reports the cleanup failure.
Do not blindly rerun activation or assume rollback. Inspect that selected job,
its actual client and the privately recorded owned administrative resources.
If final database readback was unavailable, `activationCommitted`,
`applicationActive` and `jobState` are `null`: the earlier preflight snapshot
does not establish the worker's outcome. If the database confirms the commit
but native client verification fails, `activationCommitted:true` is retained
with `nativeClientReadbackVerified:false`; the run still fails. Neither failure
authorizes an automatic replay. Inspect the selected job through the approved
private route before deciding the next governed action.
After a host/process interruption, `finally` cannot be guaranteed: use private
IAM audit and the selected job's recorded state. Never delete clients by a
prefix or end an unrelated preexisting session. Remove the protected session
and configuration files through their owner after the operation and retain
only sanitized results.

`containerImageIdentityVerified:false` is intentional: this in-container tool
does not attest the deployment manager's image identity. Record that external
readback alongside the exact CLI result. `productionAccepted:false` remains
explicit; app activation still needs the real consumer/admission/session and
other outstanding acceptance work.

## Isolated native acceptance

The coordinator's workflow first pulls the exact profile API/IAM images and
the pinned PostgreSQL image, then removes registry credentials. The driver pulls no images
and receives no service credentials. Run each profile on its own runner:

```sh
node infra/scripts/run-reviewed-activation-native.mjs \
  --profile legacy --output /absolute/owned-0700-directory/report.json
```

Use `selected` for the second job. Full source history, `CI=true`,
`GITHUB_ACTIONS=true`, `RUNNER_TEMP`, Linux AMD64 Docker, and an existing
caller-owned mode-`0700` output parent are required. The output must not already
exist. The driver executes the actual CLI inside the actual pinned API image,
with its installed dependencies and independently verified compiled bytes.

Its nine controls cover image/byte identity, actual engine and constructor
records with real DNS, read-only preflight/short borrowed and missing-acknowledgement refusal, wrong-helper
refusal, native activation/readback/atomic commit, both owned cleanup layers,
prior-success non-repetition, changed-authority refusal, and a naturally aged
60-second master token refreshed within the same owned session. The latter
waits roughly 45 seconds and confirms real logout/refresh denial. IAM lifetimes
are observed, not increased.

People, role grants, request/review/job records and TXT challenges are explicitly
owned constructor fixtures in an isolated database. The DNS server is real and
the production resolver is used; no fake resolver or validator is passed. This
does not claim a browser independently reviewed a real publisher. A private
development IAM and constructor records qualify the runner mechanics, not live
deployment, TLS ingress, external publishers, or production readiness.

The driver deletes only its exact labeled containers/network, private fixture
files and owned volumes; it independently checks removal and preserves the
input images. Only its validated typed JSON report may be published. Never
upload raw container logs or fixture directories. Failure reports retain fixed
phase/operation, numeric HTTP/child status and whitelisted child error classes
without arbitrary exception text.
