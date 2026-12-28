# Security notes

The security rules the code follows, and where each is enforced. Compared with the source at `a83a82f` on 24 December 2026. To report a weakness see [SECURITY.md](../SECURITY.md); for the wider view see the [standards assessment](handoff/STANDARDS_ASSESSMENT.md).

## Who can reach what

| Boundary | Rule | Enforced in |
| --- | --- | --- |
| Browser to website | A sealed, HttpOnly cookie only; no token in the page | [`oidc.ts`](../apps/web/lib/oidc.ts) |
| Website or app to API | A checked access token, then the person, app and session are looked up again | [`auth.ts`](../apps/api/src/auth.ts), [`request-authentication.ts`](../apps/api/src/request-authentication.ts) |
| Public to sign-in service | Allowed paths only, with limits per client | [`default.conf`](../infra/iam-gateway/default.conf) |
| API to database | An account that cannot change tables or history. While it works in one organization it sees only that one's members, access and staff import | [SEC-004](handoff/DECISIONS_LOG.md#sec-004), [SEC-010](handoff/decisions/SEC-010.md) |
| API to sign-in service | No administrative credential. A private worker holds a narrow one | [ADR 034](adr/034-activation-from-the-operator-console.md) |
| Workers to the internet | One outgoing network for each worker that needs it | [`compose.dokploy.yaml`](../compose.dokploy.yaml) |
| Operator | A database role, checked on every request; a second step and a second person where switched on | [`operators.ts`](../apps/api/src/operators.ts), [`second-person.ts`](../apps/api/src/second-person.ts) |
| Signing a release's component lists | Only a job that runs no repository code | [REL-005](handoff/decisions/REL-005.md) |
| Outside contributors | Read, never run | [SEC-005](handoff/decisions/SEC-005.md) |

## Account safety

- Passwords have 12 to 128 characters and may not equal the username or email address. 10,000 widely used ones are refused ([list](../infra/keycloak/common-passwords.txt)). Keycloak hashes them and slows down guessing.
- People enter a password only on the sign-in page: no app may take one directly ([SEC-009](handoff/decisions/SEC-009.md)).
- Changing a password asks for the current one first, however recent the sign-in ([SEC-006](handoff/decisions/SEC-006.md)).
- Signing out ends the website's session on the server as well as in the browser.
- Switching account ends the earlier sign-in before the next one starts. The remembered list is a sealed cookie with names and email addresses only, and grants nothing ([ACC-002](handoff/decisions/ACC-002.md)).
- The website offers no picture resizing address, because no page uses one ([`next.config.ts`](../apps/web/next.config.ts)). Owners' pictures are checked and rebuilt once, when they are added ([DIR-005](handoff/decisions/DIR-005.md)).
- The sign-in service's cookies have names that start with `__Secure-`, so a browser accepts them only over HTTPS ([SEC-007](handoff/decisions/SEC-007.md)).
- The account pages and AccessLobby's own apps return people to exact addresses, never to a pattern.
- An app in use moves to a new address only after a DNS proof and an independent review, both checked again at the moment of the switch. Exactly one callback address is valid at any time ([CHG-001](handoff/decisions/CHG-001.md)).
- An authenticator app, passkeys, security keys and recovery codes are supported ([guide](runbooks/optional-sign-in-methods.md)).
- An access token lasts 15 minutes. A renewal token works once. "Keep me signed in" lasts 30 days, only for people who choose it.
- The API limits requests per person and app ([request budgets](runbooks/request-budgets.md)); the gateway limits sign-in, sign-up and reset attempts per client ([limits on sign-in attempts](runbooks/sign-in-limits.md)).

## Response headers

Every answer from the website, the API and the sign-in gateway tells browsers to use HTTPS only (`Strict-Transport-Security`, one year), and names its content type; text also names its encoding. The website's pages get this header and a fresh content policy from [`proxy.ts`](../apps/web/proxy.ts), its files from [`next.config.ts`](../apps/web/next.config.ts). The gateway adds it only where Keycloak has not. A gateway location that has its own `add_header` line must repeat it, because NGINX then drops the inherited ones.

## Secrets

They live in the deployment's settings and the owner's password manager, never in Git, logs or images. The migration job makes the API's database password and the activation worker's secret on a single server; on three servers both are set by the owner ([ADR 038](adr/038-three-server-production.md)). The key that encrypts the change archive ([HOST-004](handoff/decisions/HOST-004.md)) must also be kept outside the servers: without it the archive cannot be read, and with it and the storage key anyone can read both databases. Replace a secret at once if it was shown anywhere.

## Token and session rules

Validation: OIDC discovery issuer and JWKS origin, signed RS256 access tokens, exact issuer, API audience and allowed authorized party; browser code + PKCE, state, ID token signature/audience/nonce; exact callbacks and encrypted HttpOnly cookies. No password handling in Next; the reference consumer has only an optional controlled legacy-account proof fixture. No email linking or unauthenticated identity lookup. Web sessions expire without refresh. Shared sign-out uses verified backchannel logout and durable first-party session revocation; an offline peer may retain a local session until its expiry unless it independently checks/reconciles revocation.
`WEB_BASE_URL` must be a plain HTTPS origin outside localhost; the web process fails closed if the configured public origin would produce an insecure session cookie.

## Deployment rules

Production requires HTTPS, trusted proxy headers, admin isolation, secrets out of Git/logs, restricted database network, rate/brute-force controls, monitored auth failures and backup/restore proof. The local development realm is deliberately not a production security configuration. A security review must check cookie size and Keycloak token contents with a real pilot account before promotion.

Dokploy ingress is a runtime security control. Keep its deprecated Isolated Deployment option off and inspect Preview Compose: only `iam-gateway`, `api` and `web` may join shared `dokploy-network`, and no application service may publish a host port. The separate [holding page](runbooks/holding-page.md) also joins `dokploy-network`: it has no secret, no application network and no upstream, and answers only when no other route does. The `iam` service and databases stay on internal networks. The gateway must allow only the first-party realm and its `/resources/` assets; reject `/admin/`, `/realms/master/`, root and management paths even when reached directly from the proxy network. The gateway overwrites untrusted `Forwarded` and `X-Forwarded-*` headers before Keycloak's `KC_PROXY_HEADERS=xforwarded`; check the HTTPS issuer and effective client address in staging. Its client IP will be the Traefik container address until a separately reviewed trusted-proxy configuration is added, which reduces the accuracy of per-client brute-force controls. A fixed Keycloak hostname protects the issuer URL but does not by itself prove the client address is trustworthy. Do not call the ingress review complete until these checks pass against the deployed route.
