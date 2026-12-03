# Round19 — native shared-logout completion

Baseline actual main: `3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22`.
This continues the existing native first-party authentication/session mission;
previous signed-claim and callback qualification is not counted as new work.

## Reproduced gap and correction

`recordSharedSessionEnd` treated any HTTP2xx response with the expected body as
completed durable session ending. In particular, accepted202 or partial206
could pass as completion and let the actual `/auth/logout` handler redirect the
browser to issuer logout. The existing API contract requires completed200.

The new test executes the actual logout route and uses real owned loopback HTTP
for discovery and `/v1/session/end`. Before correction, all three incomplete or
wrong-status subcases (202,206,201) incorrectly handed off to the issuer; genuine
200 and the explicit absent-only legacy404 controls passed. No real identity
provider or account is used by this reproduction.

The shared marker client now requires exactly200 before accepting its completed
acknowledgement. A refused acknowledgement produces the existing safe
`shared_logout_unavailable` destination; local cookie clearing remains intact.
It does not retry the marker, replay issuer logout, change token/session expiry,
refresh authentication or widen upstream-provider policy. Genuine200 and the
existing404 compatibility remain supported. The test independently asserts one
marker call per deliberate request, bearer-in-header/bodyless HTTP, the local
cookie disposition, and the deliberate browser handoff without server replay.

## Validation and boundaries

From `apps/web`:

```sh
node --import tsx --test test/shared-logout-completion.integration.test.ts test/shared-logout.test.ts test/logout.test.ts
node node_modules/typescript/bin/tsc --noEmit
```

Result: **10 tests passed**, no failures/skips; direct TypeScript checking and
`git diff --check` pass. Existing receipt-aware/legacy logout, cross-origin and
invalid-scope refusal, local-only cookie clearing and unavailable/malformed
marker handling remain covered. Existing exact-lock dependency directories were
reused without changing a package manifest or lockfile.

No protected host, live native IAM, SMTP/recipient, WordPress site, account,
operator role, recovery point, installed artifact or physical device was touched.
The owned HTTP result is not actual shared-session propagation or production
acceptance. Fresh source/CI/publication and separately selected installed-host
acceptance remain required for these changed bytes. Production remains NO_GO.

Observed author work began `2026-12-03T16:40:26Z`; the coordinator receives the
closed commit boundary for shared UTC-union accounting.
