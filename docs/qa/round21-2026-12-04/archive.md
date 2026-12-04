# Round21 offline native custom-archive reader

Base: actual main `ebb70ac2826baac072d079d354ac571eeb3c90dd`, tree
`2b203863de042f50feb84f7e4276d10d2d38e8bc`.

`infra/operations/inspect_native_postgres.py` adds the next bounded offline
inspection step after a successful privacy-retained object inspection and the
unchanged native-gzip inspection. It does not select a provider object, change
an anonymous-access decision, download bytes, or accept recovery. The currently
observed provider HTTP400 results still fail its input gate.

The input contracts are exact: one retained `iam` or `identity` object, its
matching successful gzip report, and a private reader configuration containing
only `contract`, `pg_restore`, `sha256`, and `version`. The reader contract is
`accesslobby.native-postgres-reader.v1`; version is exactly `17.11`. The absolute
reader path must identify a protected, executable, single-link ELF. Its SHA-256
must match the independently supplied trusted reader pin. A matching pin does
not establish the pin's provenance or trust the archive's producer.

Example invocation, using deliberately illustrative private paths:

```sh
python3 infra/operations/inspect_native_postgres.py \
  --inspection-report /private/inspection.json \
  --gzip-report /private/gzip.json --role iam \
  --reader-config /private/reader.json --work-dir /dev/shm/private-reader
```

The tool opens and checks protected input descriptors, bounds the reader copy
to its recorded size and 64MiB, verifies its hash, and executes a sealed anonymous
ELF copy. Linux seals are read back before execution. It checks the reader's
exact version, then streams and hashes the complete single gzip member into an
anonymous 0600 tmpfs file. Both the work directory and actual file descriptors
must be on tmpfs. CRC, trailer, full compressed/plaintext sizes and digests must
match the prior reports. Replaced or changed inputs fail the final custody check.

Only `pg_restore --version` and `pg_restore --list <readonly archive fd>` can be
invoked. No caller-supplied reader arguments, database credentials, inherited
PostgreSQL environment, SQL execution, restore, or login are supported. The
reader has wall, address-space, CPU, descriptor, core, file-output and captured
stdout limits. Every launched reader is killed and reaped on failure, including
process-monitor setup failure. Native stderr is discarded. Temporary plaintext
is anonymous before writing and closes on success and failure.

Defaults are 256MiB compressed/plaintext, 4MiB TOC output, 100,000 TOC entries,
120 seconds overall, 256MiB reader address space, and 10 reader CPU seconds.
Operators can lower these limits. Compressed/plaintext settings have a hard
20GiB ceiling; TOC output is capped at 16MiB and reader address space at 512MiB.
Unsupported Linux execution/sealing/tmpfs facilities fail closed.

The report exposes fixed structure/version/compression fields, byte counts,
digests, reported/default-selected TOC counts and `tocClassPrefixesObserved`.
That last field classifies fixed text prefixes only; it is not a canonical SQL
object inventory or a statement that identifiers or SQL are safe. Default TOC
selection can omit internal entries, so its count can be smaller than the
archive's reported total. Raw names, TOC text, paths, SQL, headers and native
errors are never emitted. PostgreSQL17.11's custom archive format is qualified
only at archive version `1.16-0`, integer width4 and offset width8.

| Check | Author observation |
| --- | --- |
| Focused custody/process tests | 10 groups PASS using an explicitly synthetic owned C ELF; actual file descriptors, environment isolation, seal execution, CPU/address-space/output/wall termination and cleanup exercised |
| Malformed/refusal controls | Failed/unretained/privacy400 reports, contradictory gzip claims, changed reports/objects, unsafe paths, unknown reader bytes, wrong versions, CRC/truncation/multiple members, marker-only payloads, malformed/duplicate/oversized TOC refused |
| Local real17.11 client build | NOT RUN to completion: official PostgreSQL `REL_17_11`, commit `083ac033419f690758508e08c1736089384bbee8`, configure refused missing bison; flex is also absent. No package installed and no prerequisite faked |
| Full real17.11 production runner | Required separate CI fixture; no local Docker or native `pg_restore` is available. The synthetic unit reader is explicitly not native archive proof |
| Existing gzip/core scripts | Unchanged; their prior acceptance is not re-counted as a new fix |
| Actual provider/recovery | NOT RUN. No retained provider download, actual archive reader acceptance, restore, fresh login or rollback is inferred |

The separate native CI fixture must produce a real custom archive with actual
PostgreSQL17.11, exercise the **unmodified production CLI, native ELF pin,
sealed descriptor and resource limits**, and retain positive and malformed
original reports. An adapter-only result is insufficient for that qualification.

`pg_restore --list` parses archive metadata and the TOC. It does **not** validate
every table-data block or establish SQL validity, producer authenticity, trusted
capture checksums, encryption, corresponding-store atomicity, recoverability or
human login. All corresponding acceptance flags remain false. Production
remains **NO_GO**.

Focused author command:

```sh
python3 -m unittest discover -s infra/operations -p test_inspect_native_postgres.py -v
```
