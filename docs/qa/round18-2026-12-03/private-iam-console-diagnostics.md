# Round18 actual private-console failure and bounded diagnostics

Actual CI run47103435276, job144242856843 failed the trusted-TLS real-admin
console step. Original artifact15719425044 is1321bytes, SHA256
`704b20bc8e870401a24ee224fedc137620a135d3ee064a0d20e3bf6d62fe7296`.
Its original ZIP was downloaded and hash matched before reading report.json.
Artifact metadata identifies headf0db7d465d160a49aa315f62668c536b27e83953;
the report truthfully identifies synthetic CI source
50f3e2ade7c2abb8e9581864149af35af4b3f383. Both actual Git objects have tree
75efd9f586b813545500935aa3d56477848c8b0b; they are not relabelled as the same commit.

The report passes public boundary, root/nonroot private trusted-TLS probes,
loopback bindings, hardening and root-worker identities. All five services were
running without OOM at failure; owned-resource cleanup passed. Failure is only
trusted_browser / assertion_or_prerequisite_failed, with no specific browser
exception or substage retained. The database log's serverStartupFailed category
is not established as the cause. The actual browser failure's cause remains
**unknown**. No product behavior correction is inferred from this artifact.

The fixture now records separate NSS/proxy/launch/page/navigation/login-form/
credential-fill/submit phases. It retains browser version, fixed counters and
booleans for navigation status, canonical/foreign requests, failing resources,
request/runtime errors and crash state. First failures retain only allowlisted
exception names and network codes. It records no authenticated URL, selector
result text, DOM, browser exception message/stack, credential, cookie or token.
Counts and first-category records are bounded; arbitrary event data is discarded.

All original assertions, trusted certificate setup, exact proxy/origin controls,
real admin credential/login, realm/client visibility, TLS security details,
logout and cleanup remain. The existing60second waits are unchanged. This is a
diagnostic improvement, not a passing rerun or a guessed fix.

Local checks:

```sh
node --check infra/scripts/private-iam-console-live-smoke.mjs
node --test infra/private-iam/test_connect_proxy.mjs
```

Result:12 tests passed, no skips, including actual owned CONNECT/TLS trust and
wrong-name/untrusted-certificate refusal plus browser diagnostic canaries.
`git diff --check` passes. Full Docker/private-IAM runtime verification remains
an exact-successor CI gate. No host probe, mail, live IAM, policy, pin, dependency
or installed state changed. Production remains NO_GO.
