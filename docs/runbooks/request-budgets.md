# API request budgets

This helper supplies practical **per-instance** in-memory request budgets for the controlled pilot. Each API process starts with fresh independent allowances; replicas, restarts and failover do not share a quota or durable ban. It adds no Redis/provider and does not establish Internet-scale abuse protection, load capacity, trusted proxy topology or production acceptance. No live or stress test is included.

These API budgets do not rate-limit public IAM credential login, registration, password reset or email/recovery delivery. API `auth-resolution` protects bearer verification/identity resolution, not IAM password verification. Native IAM brute-force/registration/recovery controls, outbound delivery limits and edge request budgets require separate qualification of the actual ingress topology and current realm/delivery configuration. Existing native brute-force evidence remains a separate result; this package does not close that live gate.

Create one `RequestBudgets(loadRequestBudgetConfig(process.env))` at process startup. Configuration errors must stop startup; do not catch them and silently disable budgets. The constructor copies/freezes policy. Root integration owns HTTP wiring; the helper itself changes no route or authorization rule.

```ts
const decision = budgets.decideAnonymous('auth-resolution', req.socket?.remoteAddress);
// Perform existing token verification/current person resolution only if allowed.
// After that existing verification, use its durable person and verified client:
const privateDecision = budgets.decidePrivate('expensive-export', {
  personId: person.id, clientId: actor.client,
});
```

`actor.client` is the existing token verifier's client field, not a requested/header client. The helper accepts no bearer, receipt, SID, provider subject, email, organization, role, requested person, request object or forwarding headers. Passing a typed `VerifiedBudgetSubject` is a caller obligation to use verified **current** person/client data; the type is not token verification. Budget admission never authenticates or authorizes a caller and never replaces current person/session/role/ownership/membership checks or their final fences.

Use the server's direct socket remote address for anonymous work. Do not use `X-Forwarded-For`, `Forwarded`, `req.ip` derived from unqualified proxy settings, client-provided IDs or capability text as bucket identities. IPv6 spelling variants and IPv4-mapped IPv6 normalize to the same address. Missing, unusable or malformed addresses share one conservative `unknown` bucket. An existing reverse proxy may therefore aggregate many humans under one address: qualify that topology and the chosen limits explicitly before changing trust. This helper does not add proxy trust.

| Stable class | Identity | Current HTTP integration | Burst | Sustained refill/minute |
|---|---|---|---:|---:|
| `auth-resolution` | Server socket address | Before bearer verification/person resolution on private API operations | 600 | 300 |
| `capability` | Server socket address | Before peer-session capability parsing/status/end work; do not key by unverified client header or capability | 1200 | 600 |
| `private-read` | Verified current person + client | Ordinary authenticated reads, including admin reads; exports use their own class | 600 | 300 |
| `expensive-export` | Verified current person + client | Audit CSV and application-grant CSV export | 12 | 6 |
| `invitation-write` | Verified current person + client | All authenticated non-GET work through the common person wrapper, including invitations, organization/member changes, grants/revocations and operator writes; explicit app creation is separate | 40 | 20 |
| `app-registration-write` | Verified current person + client | New app request creation; subsequent edits/proof/lifecycle use the common private-write class | 30 | 10 |

Classify routes with a server-owned method/route mapping and charge each applicable class exactly once before its expensive work. Request/query/body/header values cannot select the class. Keep health/readiness and public static responses outside these private-operation classes. Use the existing verified subject for private operations, never a subject supplied by a route parameter. Anonymous pre-authentication and private-operation budgets are separate and may both apply. HTTP integration must preserve the client's explicit handling of 429 and logout retry/local-session-clearing behavior; a denied request must not be reported as a completed central revocation. This helper performs no operation or retry on behalf of a denied request.

An allowed decision is `{allowed:true}`. A denied decision always contains only `{allowed:false,status:429,error:'request_budget_exceeded',retryAfterSeconds:N}`. Set `Retry-After` to the positive integer's decimal seconds; send the fixed error code with the API's existing request ID and `Cache-Control: no-store`. Do not expose table occupancy, keys, person/client/IP identity or which budget was depleted. Do not log tokens, capabilities, raw subjects, socket identities or internal hashes. Safe aggregate counters may use the fixed server-selected class and allow/deny outcome. If a request exhausts a subject bucket, the delay is the ceiling until one token, at least one second; a full table returns 60 seconds conservatively.

All six classes have separate bounded tables. Default `REQUEST_BUDGET_MAX_BUCKETS_PER_CLASS=4096` limits the combined total to 24,576 entries. Accepted range is 16–20,000 per class. Entries retain only a process-keyed HMAC, integer token credits and time observations. Raw person/client/IP identities are not stored in buckets. Configuration and errors never echo environment values. Ordinary requests examine at most eight entries for cleanup; admitting a new identity to a full table examines at most 64 more. No timer, database write or unbounded cleanup scan runs.

`REQUEST_BUDGET_IDLE_TTL_SECONDS=900` accepts 60–86,400. Cleanup may remove only fully replenished buckets. Expiring or evicting a depleted bucket would grant an early fresh burst, so an idle partial bucket stays until fully replenished. A full class table conservatively denies new identities rather than resetting active buckets. One class's hostile identity churn cannot allocate into another class's table. Cleanup is incremental on subsequent requests to that class, not a wall-clock deletion guarantee.

For each class, configure `REQUEST_BUDGET_<NAME>_CAPACITY` (1–10,000) and `REQUEST_BUDGET_<NAME>_REFILL_PER_MINUTE` (1–60,000). `<NAME>` is `AUTH_RESOLUTION`, `CAPABILITY`, `PRIVATE_READ`, `EXPENSIVE_EXPORT`, `INVITATION_WRITE` or `APP_REGISTRATION_WRITE`. Values must be canonical positive decimal integers; zero, empty, negative, fractional, exponential, unsafe, out-of-range and unknown `REQUEST_BUDGET_` settings reject startup. There is no disable switch. Other environment settings are ignored by this parser. Change pilot limits deliberately using observed aggregate denials and legitimate traffic, then qualify the exact deployed configuration separately.

The default clock uses `performance.now()` at millisecond precision. The helper clamps observations monotonically; a clock rollback cannot refill tokens, and long elapsed periods cap at capacity before multiplication. Integer token credits preserve exact refill at a millisecond boundary even after many denials. Deterministic tests inject a fake clock and cover boundaries, aliasing, class/person/client isolation, bounded-table refusal/eviction, invalid configuration, monotonicity and safe output. These source tests are not HTTP wiring, distributed quota, live topology, stress or production evidence.

The current Compose API uses these reviewed defaults. Custom REQUEST_BUDGET environment values must be explicitly forwarded in deployment configuration and separately qualified. The own shared-session ending endpoint uses the anonymous authentication budget; receipt status/end and public consumer capabilities use the anonymous capability class. No forwarded address or route spelling selects a stronger allowance.
