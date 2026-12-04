# Round20 native authentication and human recovery review

Reviewed source is actual main `2ef8d757799d0f64acb7ce8b6209649fc17104ce`,
tree `821cc5819e11b873939f3a8ae4f94ade5b9c71c4`. This finite review found no
new consequential defect requiring a native-authentication or private-MFA
runtime change. It preserves the qualified Round19 bytes and does not repeat
their broad regression suites or count their fixes again.

| Existing package | Source boundary reviewed | Actual next dependency |
|---|---|---|
| Native sign-in and account access | Deliberate GET callback; one state/code; sealed flow and approved return; real signed ID/access binding; absolute bearer/receipt cutoff retained through JWKS and account work; final cookie seal refuses elapsed lifetime. Failed callbacks preserve replaceable cookies. | Deliberately selected installed artifact and fresh owned human Code+PKCE journey. Source review is not installed authentication or cross-app logout acceptance. |
| Private IAM administration and lost-factor recovery | `privileged_mfa.py` requires actual server26.8.2 before client/flow/target inventory and mutation. Recovery retains native disable/logout/cutoff, temporary password, selected factor deletion, required actions, audit and bounded failure-disable behavior. | Reported installed26.7.4 remains incompatible with this helper. A qualified deliberate26.8.2 transition still needs fresh corresponding recovery/rollback evidence and actual trusted-TLS human enrollment/recovery. No version fence is relaxed. |
| Ordinary password recovery on the existing engine | `request-fixture-recovery-email.mjs` already explicitly supports26.7.4 as well as26.8.2, matches actual server version, verifies a full signed human master-realm session, and defaults to read-only preflight. | Resolve a conforming full native human-admin session, exact existing target/contact and protected custody; then genuine inbox, native form and fresh credential observations. This narrower existing26.7.4 path does not require the26.8.2 privileged-MFA helper. |

The last distinction matters for execution: missing privileged-MFA compatibility
does not by itself block the already supported targeted password-recovery
preflight. The [existing runbook](../../runbooks/targeted-recovery-email.md)
uses the same existing qualification account and contact, Forward Email587
with authentication and STARTTLS, an exclusive private operation journal and
one action-email request per operation. It does not rewrite realm/mail policy,
set a password, change contact verification, create an account or grant a role.
Lightweight administrator tokens missing signed `sub`/`sid` remain refused;
changing a live client automatically is not a workaround.

If the historical fixture password is unknown, the runbook already defines two
genuine delivered recovery cycles: establish P0 through the first native form,
then replace it with P1 through a distinct operation and prove P0 denial/P1
success in separate fresh credential prompts. Quiet SSO is insufficient. Check
the same durable person and existing WordPress mapping without relinking or
email matching. An accepted action-email request is not inbox delivery or
completed password recovery. Those authorized recovery cycles are separate
from the single approved monitoring test; neither history permits replay of an
uncertain send or deleting a journal to retry.

An additional small owned-loopback check was already executed during this
review before the coordinator requested no repeated version-refusal tests.
Its [receipt](identity-version-fence.json) is retained transparently: plan,
apply and recover each observed an HTTP200 server-info body reporting26.7.4,
made exactly that one GET, and refused `qualified_engine_version_required`.
There were zero writes and the owned HTTP server stopped. This is existing
source/transport fence verification, not a new defect, a new regression-test
addition, native engine execution, trusted-TLS proof or a protected-host read.

No host, mail request, inbox, IAM setting, account, mapping, role, session or
installed artifact was touched. Production remains **NO_GO**. Runtime files
are unchanged; the six reviewed SHA256 bindings are:

```text
4d1bf15bf5ba94092b82c3447b222312283155cbd0ff4bde65876c6cc842bcd2  apps/web/app/auth/callback/route.ts
bb27aa170cb11c024959374e4204b140a4f59cacbfd366f680834223b756f432  apps/web/lib/oidc.ts
9eb7303b8bb7a5b6bf3de8815bb0c610b1ea79f6d836d1306189c15bd52bf26b  apps/web/lib/account-landing.ts
f0dfd8e7d3511eea5e837e86a241765a5020f1e595704fde592957516a09105d  apps/web/lib/session-receipt.ts
da973cb0842b43dc09d3d736f746ab8889d7d4da73b9e3e4f8d6439ed00202be  infra/private-iam/privileged_mfa.py
d02608e49b2881b59e47d90cfe98e9e68b12c3e11170d9863303eb52a7da48d5  infra/scripts/request-fixture-recovery-email.mjs
```
