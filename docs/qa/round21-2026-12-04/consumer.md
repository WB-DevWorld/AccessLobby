# Round21 — actual-consumer-runtime public connectivity reader

Baseline is actual main `ebb70ac2826baac072d079d354ac571eeb3c90dd`, tree
`2b203863de042f50feb84f7e4276d10d2d38e8bc`. The historical consumer callback502
remains **UNKNOWN**. A current successful discovery or health read cannot explain
that earlier callback or establish token exchange, sign-in, account/session
creation, app admission, resource permission or recovery acceptance.

## Qualified source and scope

New standalone source: `examples/reference-consumer/inspect-runtime.mjs`.
SHA-256: `c4d277e45b71602629d1e1010ac3e992a13dc020308286402403846b7b792f22`.
It imports only Node builtins. No server, configuration parser, Dockerfile,
package/lock file, runtime input or existing application module was changed.
The consumer Dockerfile names its existing runtime modules explicitly in COPY;
this new module and its test are outside that list. This is an operator reader,
not a new installed application release or a reason to republish the five
qualified Round20 images.

The CLI accepts no endpoint, header, credential, CA, TLS or deadline arguments.
It validates existing `OIDC_ISSUER`, `ACCESSLOBBY_API_URL`, `OIDC_CLIENT_ID` and
`CONSUMER_ORIGIN`. Existing consumer URL checks are inline in server.mjs; the
separate config.mjs exposes only boolean feature parsers, so no reusable URL
parser was bypassed or changed. The reader deliberately accepts only canonical
queryless, credential-free configured URLs and the current native Keycloak
profile. It is not a generic OIDC-provider compatibility inspector.

At most four bodyless GETs use builtin Fetch and the process's inherited trust:
exact issuer discovery, exact native issuer `/protocol/openid-connect/certs`,
and the configured API's public `/health/live` and `/health/ready`. Metadata must
name the exact configured issuer and native same-origin auth/token/certs/logout
URLs, RS256 and S256 before the fixed JWKS path is requested. No metadata-selected
alternate path or redirect is followed. No login, token, callback, logout,
bearer, cookie, account, activation or mutating request is made.

Each request includes headers/body consumption in its five-second abort budget;
the overall read has a twenty-second abort budget. Decoded discovery/JWKS bodies
are capped at256KiB, health at8KiB. Bounded public-key shape checks reject private
material, duplicate supported key IDs, missing supported RSA keys and unusable
RSA inputs. This does not verify an actual signed token. Health versions must
be40-hex source identifiers and agree between live/ready; those observed values
are compared in memory, not printed or accepted as an expected image identity.

Output is one categorical JSON object. It contains fixed stages/refusals and
optional numeric HTTP status, no endpoint, metadata/key value, environment,
response body, token, identity, exception message or traceback. Actual Node
version is reported separately from tested24.22.3; supported Node24-family
capabilities do not imply that another patch was tested or security-qualified.
Unsupported families/capabilities refuse before any GET. Disabled TLS
verification refuses before network work; the tool changes no trust settings.
IAM engine version remains `NOT_OBSERVED`, original callback cause `UNKNOWN` and
runtime security qualification, authentication and installation flags false.

## No-install invocation in the unchanged existing consumer

Cursor first identifies the existing approved consumer container and its actual
Node binary/user/environment from the protected baseline; a newer image is not
selected merely to run this reader. Verify source against the eventual immutable
operator manifest and the above SHA before streaming those bytes to a new,
one-off Node process inside that same container:

```sh
(
  umask 077
  set -C
  docker exec -i "$APPROVED_EXISTING_CONSUMER_CONTAINER" node --input-type=module - \
    < "$QUALIFIED_CONSUMER_READER" \
    > "$PRIVATE_DIAGNOSTIC_JSON" 2> "$PRIVATE_NODE_STARTUP_STDERR"
)
```

All variables are privately selected exact existing targets/qualified input or
protected output paths; these are not values to guess from this public document.
Use exclusive protected output custody without overwriting prior evidence. Do
not use docker attach, replace the running process, copy/install files, override
container environment, add a CA or disable verification. Qualified byte-identical
stdin and file execution produce the same positive report. The one-off reader
exits after stdout is flushed, including on refusal; this stops native pending
resolver workers from extending the command after its bounded report. It does
not terminate the separate application server.

Native Node may emit a startup warning containing an inherited missing CA path
before any JavaScript can run. The tool cannot safely suppress that in advance.
Capture stderr only in protected custody as above and never paste it into public
evidence. Parse/share only the categorical stdout JSON. A missing/unreadable CA
must not be repaired or replaced merely to make this diagnostic pass. Its actual
trust refusal is useful evidence; it is not the historical callback diagnosis.

## Validation and retained failures

The focused suite uses actual Node24.22.3 builtin Fetch against an owned ephemeral
HTTPS server and generated fixture certificate. Only the test child receives
that fixture trust through its startup environment; the reader never injects a
CA or alternative transport. It checks positive file/stdin equality, untrusted
certificates, disabled verification, native startup-warning separation, redirects,
issuer/endpoint/profile mismatch, malformed/oversized/truncated bodies, HTTP and
transport failures, public/private/duplicate/unsupported JWKS shapes, health and
source-version disagreement, unsafe arguments/configuration, and real five-second
header/body stalls. Request capture permits only the four fixed GET paths and
checks no Authorization or Cookie header. DNS/TLS/transport code categorization
is a separate constructed-error mapping control, not a live DNS acceptance claim.

`node --test examples/reference-consumer/test/inspect-runtime.test.mjs` passes
**31/31**,0skips in14.95seconds. Independent final review binds the above source
SHA and reruns the same owned-TLS suite: **31/31**,0skips in14.39seconds; it
approves output/privacy, process deadline and application-build separation.
`node --check` and `git diff --check` also pass. The prior92 consumer cases were
not rerun solely for count; existing application behavior is unchanged.

An initial uncontrolled `.invalid` resolver expectation failed: one run correctly
reported a deadline while its native resolver held the process open beyond the
flushed report; later runs did not establish the expected DNS category. That
external-resolver fixture was removed instead of weakening an accepted outcome
or claiming a DNS cause. The standalone post-flush exit correction is retained.
All final owned-transport cases remain mandatory; original failed expectations
are not counted as application defects. Physical/installed execution is NOT RUN.

No host/provider/IAM/mail/app configuration, account, grant, activation job,
application image or WordPress state changed. This tool's source qualification
and a future scoped runtime observation do not accept the historical502 or
production. Production remains **NO_GO**.
