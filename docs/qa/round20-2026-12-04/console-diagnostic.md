# Round20 private-console diagnostic follow-up

The first B20 head `b20afa7c47212dd8e99328963b3a560eaeaec79b`, tree
`b0877c23cea70792d4a91e3a79cce84e9ef7b082`, failed native private-console job
`144971424526` in CI `47312587883`. Its actual equal-tree PR checkout was
`2fb619e77543d5b0ac564c733698f436f6cbe6d6`. Original artifact `15829756961`
is1524bytes, SHA256
`232eedf36963658d4bcbe90cb23a9ec539950da173be01f996b49be567e6d1cd`.
The first navigation failed before a document response, login form or credential
entry. Existing public/private TLS probes and service-state observations passed;
the browser failure was unclassified with no allowlisted network code. Its
cause remains unknown. These observations do not establish a credential failure,
a transient runner fault, or a production private-route failure. The original
failure, archive and source bindings remain preserved separately.

This follow-up changes diagnostic observations only:

| Observation | Meaning and limit |
|---|---|
| Fixed Chromium transport codes | Adds known empty-response, HTTP2, connection, network-access, proxy and related categories. No raw browser exception, URL, page content or arbitrary code is exported. |
| Fixed browser-operation flags | Distinguishes timeout, navigation interruption and closed page/browser messages. `operationTimedOut` also covers later form/selector waits; it does not mislabel them as failed navigation. The existing phase remains the operation identifier. |
| CONNECT counters | Records requests, exact-authority/head refusal, accepted tunnel, upstream attempt/connection, remote EOF, timeouts and first observed socket-close order. Nine fixed Node-error buckets per side never retain error text, authority, port, headers or bytes. Counters saturate at2147483647. |
| Outcome snapshot | The existing native smoke records a deep copy before browser/proxy cleanup. Cleanup therefore cannot manufacture events in that outcome snapshot. Close order is observed event order, not a claim about who caused a failure. |

Routing, allowed authority, loopback destination, HTTP status behavior, request
and idle deadlines, maximum connections, certificate trust, browser options and
retry behavior are unchanged. The snapshot API cannot alter stored counters.
The CLI retains its existing output/operation behavior. No package or lockfile
changed and no installed private route was contacted.

`node --test infra/private-iam/test_connect_proxy.mjs` passes all15groups,
including real HTTP/CONNECT authority refusal, actual upstream `ECONNREFUSED`,
observed EOF/client close, genuine TLS CA and hostname verification, deep-copy
and private-canary checks. Independent source review found a timeout-label
ambiguity; it was corrected to `operationTimedOut` and the selector-timeout
control now proves no navigation-timeout field is emitted.

The [portable owned-wire fixture](console-wire-fixture.mjs) and
[actual receipt](console-wire-proof.json) exercise Chromium158.0.8127.0 with
genuine NSS CA trust, a loopback HTTPS server and the actual CONNECT helper.
The trusted document completes; a foreign authority is refused; a deliberate
client-context close is observed; closing the owned upstream produces both
native browser `ERR_TUNNEL_CONNECTION_FAILED` and proxy `ECONNREFUSED`. No
`ignoreHTTPSErrors` or certificate exception is used. Browser/proxy/server and
temporary CA/profile files are removed. The receipt binds the exact executed
proxy, diagnostic module and fixture SHA256 values.

Set `AL_BROWSER_EXECUTABLE` to an already installed owned Chromium executable
and, when dependencies are outside the checkout, `AL_PLAYWRIGHT_MODULE` to the
already installed exact Playwright package. Then run:

```sh
node docs/qa/round20-2026-12-04/console-wire-fixture.mjs
```

Independent fixture review also found that an assertion inside a negative
navigation catch could be caught by that same branch. The final fixture instead
captures only `goto` failures, then requires both an actual exception and the
expected fixed browser code outside the catch. The final source-bound receipt
was regenerated after that correction. Earlier observed browser codes were real;
no original failure is relabeled as a successful test.

This local browser is158; the original failed hosted browser was153.0.8010.12.
The fixture is transport/diagnostic proof, not native IAM administration, human
MFA, installed-host or production acceptance. Fresh changed-head applicable
CI/theme/private-tool jobs, original image audit and later actual-main and
publication qualification remain required. No unchanged failed job was rerun.
Production remains **NO_GO**.
