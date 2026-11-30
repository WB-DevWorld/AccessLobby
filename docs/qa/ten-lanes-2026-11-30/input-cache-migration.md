# Bounded public-input cache migration

Relates to #90 and #10. This is local source/component proof, not a new CI,
image, publication or live acceptance result. It follows input review
`84577639a90546be47ef5d468499ce2ccea6890d` without changing that evidence.

The coordinator reported that current-head cold preparations failed closed
with safe HTTP503 categories on the original locked inputs. The existing main
cache was reported as ID `11328175587`, 106369029 bytes, created
2026-11-30T16:53:58Z, with the exact key:

`iam-public-inputs-v1-Linux-X64-e06d5f8dec778cd3e27e2a4803a245d33f12125a2bffa21d2972089b852b3ab7`

Those remote cache facts are coordinator-supplied; this lane did not query or
restore the GitHub cache. The original package lock and source pins still match
the independently checked b1ad6c4 SHA256 constants:

| File | SHA256 |
| --- | --- |
| `infra/keycloak/runtime/packages.lock.json` | `4031833ac5a9d6ca00f0a0fead9821ea211e297774169a3165403ece9c1914ec` |
| `infra/keycloak/source-build/pins.json` | `0ef1deadda4fcb6bdf08de26442dc6e2005f3934fe213a2a10ffd73555dc9262` |

## Helper contract

`migrate_public_input_cache.py baseline` emits only
`baseline_cache_compatible=true|false`. Both manifests must match exactly;
links, nonregular files, missing files and a manifest above1MiB disable the
baseline rather than cause an unbounded read. A normal future lock/pin update
therefore disables this one fallback without disabling cold acquisition or a
matching new primary cache.

The `restore` command checks the action's actual outcome, matched key, current
primary key and runner OS/architecture. It permits an empty miss, the exact
current full key, or the one frozen baseline key with compatible manifests on
Linux/X64. Prefix matches and unrelated full keys refuse. The baseline cannot
be relabelled as the current primary to bypass its compatibility gate.

A failed restore may discard only the fixed `cache` child of
`$RUNNER_TEMP/accesslobby-iam-build`. Validation opens every ancestor with
no-follow directory descriptors, checks ownership and refuses a runner temporary
directory writable by group/other, and requires the fixed IAM parent to be owned and0700.
The cache itself must be an owned real directory. Symlink-resistant,
descriptor-relative removal preserves both ancestors, adjacent files and
external symlink targets. Caller-supplied alternate cache paths are ignored;
an unsafe or uncertain cleanup refuses before the emitter. The workflow must
create that private parent fresh; metadata checks do not independently prove
its job provenance.

Restore success and refusal both produce bounded transport-only JSON on
stdout. Refusal also writes one fixed category to stderr. No supplied key,
path, credential or exception text is printed. The result always says that
input verification is required and does not accept an actual build.

The current emitter remains mandatory after this gate. It independently
checks the original archive/package bytes, sizes and links before publishing
its complete context. Root owns workflow wiring and saving a successful
preparation under the new full-policy primary key. A baseline hit must not
suppress that save. No hash, URL, TLS, retry, deadline, severity policy or
selected/live image pin changes here.

## Validation and limits

All15 focused tests pass:

`python3 -m unittest discover -s infra/keycloak/source-build -p 'test_migrate_public_input_cache.py' -q`

They cover current/baseline/miss acceptance, incompatible and missing pins,
unsafe or oversized manifests, unexpected prefix/full matches, platform and
environment validation, safe partial cleanup, external-link survival,
ownership/private-parent/ancestor refusal, exact baseline output and bounded
success/failure JSON. Real local `baseline` invocation prints compatibility
`true` against the unchanged original manifests. `git diff --check` passes.

The root's proposed CI/theme/publication sequences were inspected read-only:
baseline compatibility gates the single frozen restore key, the guard precedes
the new emitter, the current primary includes this helper, and successful
preparation saves according to the current restore's exact-hit result. This is
source wiring review; no action run, cache restore, publication, Docker or live
operation was performed by this lane. No broad suite was replayed.

Active UTC interval starts2026-11-30T18:04:35Z. No waiting interval was included;
the local commit handoff records the final packaging end time.
