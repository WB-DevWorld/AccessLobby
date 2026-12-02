# Resolved platform identity when Docker reports an index

Actual F5 main CI46957700440 and its real five-image vulnerability audit passed.
The following publisher46962236809 inspection failed all five identities. The
original failure remains retained; no complete package was selected.

Bounded diagnostics5023dfac/run46965702592 and df657fc/run46967405258 reproduced
only runtime_identity_mismatch on five owned inert containers. Docker29.4.2
with its containerd image store returned each published top-level index as
container.Image. The second exact diagnostic separately read all five actual
ImageManifestDescriptor child digests and linux/amd64 platforms; they matched
the already audited immutable image graphs. Both original comparisons remained
false and all five containers/images/private inputs were removed.

The inspector now projects only the optional resolved digest/OS/architecture
alongside its existing bounded state. An index is accepted only when its exact
qualified index and the actual qualified child/platform all match. An index with a missing,
wrong or partial descriptor remains refused, as does a changed recheck. Classic
config and platform-child IDs continue to work when no descriptor exists;
conflicting descriptors refuse. Role pins, source, health, platform and supplied
durable-pin comparisons remain enforced; preserve mode remains unqualified.
Descriptor annotations and the complete environment are never exported.

The CI fixture retains its sanitized positive comparison before asserting its
result, so a future false result survives cleanup. Cleanup and all live/host/
configuration/durable-state/program-behavior acceptance limits remain intact.

Validation:132 operations Python tests;32 actual Go-template cases; captured
Docker29 evidence reproduces5 old failures and passes5 corrected bindings;
20 author and48 independent negative comparisons refuse; both older identity
models remain compatible. The fixed helper has not yet run in real Docker.
Fresh exact-head CI, actual-main publication and real owned-container inspection
are required. Application/runtime source, Dockerfiles, dependencies and pins
are unchanged. No host, IAM, WordPress, mail or provider state changed.
Production remains NO_GO.

[source-proof.json](source-proof.json) and [independent review](independent-source-review.json)
identify exact operation bytes, original diagnostic artifacts and review scope.
