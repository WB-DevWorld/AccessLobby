# Round21 — required full native PostgreSQL reader fixture

Baseline: main `ebb70ac2826baac072d079d354ac571eeb3c90dd`, tree
`2b203863de042f50feb84f7e4276d10d2d38e8bc`. This fixture is separate from all
application Dockerfiles, runtime build inputs and qualified application images.
It adds no production dependency, database migration, operator installation,
provider access, IAM change or mail submission.

`ci_native_postgres_inspection.py --container EXISTING_CI_POSTGRES_ID --output
NEW_OWNED_REPORT` requires the actual GitHub CI environment and an existing
running `postgres:17.11` service. It checks server version170011, native17.11
pg_dump/pg_restore versions, actual image ID/immutable RepoDigest and the actual
native reader's SHA-256. It creates one previously absent UUID-named database,
sixty synthetic tables and rows, then obtains a genuine custom-format pg_dump.
It never changes tables in an existing application database.

The reader image uses that exact PostgreSQL service image's immutable RepoDigest
and the observed immutable RepoDigest of the explicitly declared
`python:3.12-slim-bookworm` image. Only the Python3.12 interpreter/libpython/stdlib
are copied into the PostgreSQL image; the actual native reader and its existing
libraries remain intact. The report records both input image IDs/RepoDigests,
the owned final image ID, actual Python version, native client versions, archive
hash, production source closure and fixture source hashes. The executing fixture
runner also reports its own bytes for comparison with the host's source hash.

A fresh owned container runs with networknone, read-only root, dropped
capabilities, no-new-privileges, private noexec/nosuid/nodev tmpfs and bounded
container memory/CPU/process count. It receives only the synthetic archive,
source bindings and an independently measured reader pin. The container invokes
the **full unmodified production gzip and native PostgreSQL CLIs** as actual
subprocesses. No production function, native executable or run_tool adapter is
substituted. The native inspector performs its real ELF/SHA verification,
sealed-memfd execution, anonymous-tmpfs staging and process CPU/address-space/
wall/output bounds. The fixture passes explicit CPU10s, address-space256MiB,
wall30s and TOC4MiB bounds; CPU/address-space/wall exhaustion is not separately
forced by this fixture.

H2 source `6649c11103746d4cb9fd46a39b0f03fa4a742186`, tree
`459167b98aae89355c4b034bd1e0f1562ebdad4d`, failed before the production parser at
`native_fixture_input_copy`: Docker refused cp into the read-only rootfs. The
original artifact `15846643127` is retained; all recorded owned cleanup passed.
That failed run establishes no native parser result.

The transport correction preserves the read-only root and binds only the owned
synthetic archive to `/fixture-inputs/archive.dump`, read-only. Its host parent
remains0700; this synthetic file alone is0644 so the capability-dropped container
can read its mounted inode. The image precreates the0755 input parent and frozen
source bindings from its included production modules. Returned actual source
hashes must still match the independently computed host hashes. Docker inspect
must show exactly one bind with the exact owned source/destination and RWfalse;
the report records those actual comparisons. Production fixture inputs remain
new0700/0600 files inside private tmpfs. No docker cp, writable bind, writable
rootfs, adapter or production assertion change is introduced. Owned container
removal also requests removal of its anonymous volumes. Local Docker execution
remains NOT RUN; a fresh changed-head hosted eight-case result is required. The
existing normalized-relative-report refusal regression still passes, as do
driver syntax and diff checks. The existing username/no-password command fields
and scanner checks remain unchanged.

Required cases are:

1. A genuine native archive yields a parsed TOC through the full production
   runner, with observed TABLE and TABLE DATA prefixes for the owned fixture.
2. An incorrect independent reader SHA pin is refused.
3. A PGDMP marker with padding is refused by the actual native reader.
4. A truncated genuine archive/TOC is refused by the actual native reader.
5. A native archive with a changed stored17.11→17.10 version is parsed by the
   actual native reader, then refused by the production TOC version contract.
6. A corrupted gzip CRC is independently refused by the production reader. This
   case deliberately supplies a contradictory synthetic prior CRC-success
   claim while binding the altered bytes; it proves the recheck and is not a
   successful gzip inspection or a real provider receipt.
7. Actual native TOC output exceeding a configured1KiB limit is refused.
8. Actual native TOC entries exceeding a configured one-entry limit are refused.

All upstream inspection/config documents belong solely to these synthetic owned
inputs. Their fixture privacy flags do not establish real HTTP/object privacy.
The production parser receives no database connection arguments. It reports
data-block/SQL validation, database restore, fresh login, producer/capture trust,
encryption, recovery and production acceptance false even after TOC success.
Default TOC prefix observations are not a complete SQL or object-type inventory.

First failure retains a fixed host stage, fixed case/CLI progress, bounded
synthetic-fixture-only diagnostics and the last safe production report. A build
or runner failure still writes the owned report. Cleanup resolves lost-create
acknowledgements using the previously absent UUID database name and labelled
owned container/image names. It removes the owned container/image, any Python
reference newly acquired by this fixture, private inputs and owned database;
actual post-removal checks are required. Cleanup failure fails the fixture.
The shared existing PostgreSQL service is never removed. BuildKit's shared cache
is not globally pruned or claimed absent.

Local validation: both new Python files parse and the host CLI help executes;
`git diff --check` passes. **Local native Docker execution is NOT RUN** because
this environment has no Docker. Missing local bison/flex blocked an independent
official client build; no prerequisites or native result are fabricated. The
required separately configured hosted CI job must execute this fixture and its
original report must be independently read before native production-runner
qualification. Source/synthetic owned-ELF tests are not substituted for that
native17.11 result. Production remains NO_GO.
