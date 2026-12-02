# Operator qualification and fixture-budget review — 2 December 2026

Relates to #10, #85 and #90. This is finite independent review and actual local
verification of Cursor's 62a2cbdd2bd0fef3ffae170ddada8a56668e06a1 correction.
No competing source correction, production configuration or host change was made.

## Original failure retained

PR110 head448d5abf73c82d1bd8f7dc9d745a903aa6e04888 ran CI46903618462.
Verify job143539628923 passed86 joined operator groups before the final
same-bearer revocation group received HTTP429 where it requires403. Later
missing-artifact upload messages are consequences of the stopped job.

The actual operator archive15619080276 was downloaded and verified:

- Bytes:327381.
- Outer SHA256:eb356b705608230ecb1c55902f110c16c0950f64d8ac7f588c16f1b4060af578.
- Exact inner report:27968bytes, SHA25609ba13dda442061a7320a290e221f5ced2c45df9a33715eef657b2cbc2170e6a.

The exact inner report is preserved in operator-ci-original-report.json.
Its recorded fixture source is the real PR merge commit
e3d58e4a9f89adf7b8dc8f0d6f37758b70b8ce95; an independent GitHub read
confirms its tree is f6cd102ff21d6493b979e23d17cecd1bf4cc153a, equal to the
actual PR head tree. The original429 does not identify which private/anonymous
budget was depleted, and that unlogged detail is not inferred.

## Cursor's correction preserved

The change affects only the joined fixture's captured API environment and its
dated work note. Production request-budget.ts, Compose and API authorization
are unchanged. The original same-bearer403 assertions, token lifetimes, request
deadlines and actual database role revocation remain.

The fixture uses capacity10000/refill10000 per minute for auth-resolution
and private-read. This allows its combined synthetic console journey to reach
the authority assertion instead of first exhausting the shared loopback budget.
Actual production defaults remain capacity600/refill300 per minute for those
classes. The other four request-budget classes are unchanged.

**Scope:** the separate capacity API child spreads the same apiEnvironment,
so it receives those10000 test values too. Its isolated136-request observations
are not default-budget capacity proof, production capacity or an SLA.
The original per-process isolation, workload/request/row bounds and independent
negative controls are retained; the effective values must travel with the result.

The independent request-budgets-smoke.mjs is unchanged and starts its own
minimal environment with explicit capacity2/refill1. The console environment
is an object passed to its children, not a mutation of the parent environment.
Those focused real-HTTP429 controls are therefore unaffected by the override.

## Executed verification

| Verification | Result | Scope |
|---|---|---|
| Full joined operator fixture at exact62a2cbd |87/87 groups pass, no failures|Real PostgreSQL17.11, compiled API, production Next and Chromium; explicitly synthetic loopback issuer|
| Independent actual HTTP small-budget fixture |5/5 groups pass across18requests; all cleanup confirmed|Capacity2/refill1; real401/429, private-read/CSV denial and independent-person controls|
| Request-budget component suite |16/16 pass, no skips|Unchanged production policy/parser/token-credit guards|
| Actual compiled config parser |Pass|Confirms production600/300, test10000/10000 and unchanged other classes|
| API typecheck/build and production web build |Pass|Existing unchanged frozen dependency bytes|
| Coordinator PWA rollback review |4/4 component cases pass, no skips|Actual component event behavior; no native/device result|

operator-ci-local-62a-report.json retains the complete87-group result. It
started with a clean worktree at62a2cbd, and the final same-bearer revocation
group passes without changing its expected403. The small-budget HTTP report
truthfully records a dirty worktree because this QA directory was already
untracked; no tracked source was modified, and its own source-unchanged proof
passes. Both owned PostgreSQL runs shut down normally and isolate all schemas.

The independent PWA review found no blocker in allowing one local update check
when a browser clock correction makes elapsed time negative, then resuming the
existing sixty-second throttle. Activation safety, unsaved-form checks and
identity/cache authority are untouched. Source/test hashes identify the reviewed
coordinator working-tree version in operator-ci-review.json.

Exact successor hosted CI and later actual-main image publication remain
required. These results establish neither authenticated operator access,
installed-device acceptance nor native/live IAM or production readiness.
