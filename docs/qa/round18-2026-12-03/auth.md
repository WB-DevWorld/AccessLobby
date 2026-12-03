# Round18 authentication and own-authentication verification

Baseline actual main: `9f15350436f20d09552cb75c5af2c4fb034db0ef`.
This covers planned areas01 (native sign-in/callback continuity) and02
(AccessLobby-owned authentication and signed identity).

## Corrected signed session-claim normalization

The API discarded a present non-string signed `sid`, returning an authenticated
subject with no SID. Peer clients with genuinely SID-absent legacy tokens are
supported, so malformed session-bearing input could enter that legacy path
instead of being refused at token validation. Empty-string SID was also admitted
by the claim validator, although later request authentication could reject it.

The validator now rejects every present SID unless it is a nonempty string.
Genuine absence and valid opaque strings retain their existing distinct shapes.
This preserves the existing policy and performs no revocation, identity mapping,
role, token-lifetime or registry change. It is not evidence that the live issuer
has issued a malformed claim.

The new `auth-signed-session.test.ts` uses the production `tokenVerifier`, real
RS256 signatures, an owned HTTP JWKS endpoint and the actual `jose` verifier.
Before correction the valid/legacy group passed and the malformed-claim group
failed with `Missing expected rejection` for signed `sid:null`. After correction
all seven malformed variants (null, boolean, number, object, arrays, empty
string) are refused, while absent/valid SID controls pass. Runtime-generated
keys and signed tokens are never retained in this repository.

## Validation

- API: `node --import tsx --test test/auth-signed-session.test.ts test/auth.test.ts`
  — **6 passed**, no failures or skips.
- API: `node node_modules/typescript/bin/tsc --noEmit` — **passed**.
- Web: `node --import tsx --test test/oidc.test.ts test/oidc-protocol.test.ts test/oidc-redirect.test.ts test/auth-navigation.test.ts test/auth-callback-navigation.test.ts test/auth-return.test.ts test/round13-web-auth-expiry.test.ts`
  — **27 passed**, no failures or skips. This verifies existing actual signed
  HTTP/JWKS checks, code/verifier redirect refusal, subject/client/audience/nonce/
  session binding and absolute expiry. Executing the real route module with
  owned boundaries also verifies speculative/HEAD cookie custody and deliberate
  callback completion. No web runtime edit was needed.
- Own-authentication: `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s infra/scripts -p test_own_authentication_policy.py`
  — **7 passed**. These execute the real realm-reconciliation shell logic with
  an owned native-CLI fixture, checking broker/user-storage refusal, post-update
  inventory checks, exact empty-inventory whitespace and private state cleanup.

An initial test attempt could not load `tsx` before dependency custody was ready;
that is an infrastructure failure, not the failing authentication reproduction.
Existing exact-lock dependencies were then reused without changing a manifest
or lockfile. An attempted `pnpm exec` invoked the environment fallback's
supply-chain verification instead of the intended compiler; its output is not
claimed as typecheck proof. The explicit compiler command above is the proof.

These finite source tests establish no live IAM, installed-host, mail, actual
human recovery, production, WordPress estate or physical-device acceptance.
No protected system was contacted or changed. Observed author work began
`2026-12-03T11:52:52Z`; the final closed boundary is returned to the coordinator
for union-time accounting.
