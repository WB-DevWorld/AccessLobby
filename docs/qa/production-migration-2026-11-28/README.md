# Migration delivery and local binary rollback rehearsal

R5.03 verifies migration delivery. The R5.07 evidence here is limited to API binary/schema/data compatibility. It is not a live migration, image promotion, database restore, genuine IAM login, or complete web/consumer session rollback acceptance.

The selected previous source is `8f63578deb485a9457522f2b8ff0d4b89bb2c588`. The lane starts from candidate `3ac2df7db0131b7f5c9fedce7b6b574d5b1f3891`; its SQL files and pinned dependency graph match that previous source. The machine report records the tested working-tree state, full SQL manifest, source and compiled binary hashes, native PostgreSQL version, observations, outcomes and cleanup. An integrated or subsequently committed candidate needs its own run.

## Observed defect and correction

The original migrator already enclosed the complete SQL batch in one transaction. It did not serialize separate migration processes. On an owned PostgreSQL17.11 cluster, five pairs of concurrent transactions executing the exact first migration each produced one successful run and one PostgreSQL catalog uniqueness failure (`23505`). `CREATE TABLE IF NOT EXISTS` does not make concurrent first installations safe.

The corrected runner acquires one transaction-scoped, database-local first-party advisory lock before any migration SQL. Database scope is deliberate: different `search_path` settings can resolve the same unqualified existing tables. IAM and identity remain separate databases. The full existing manifest still reruns; guarded data repairs and original ledger timestamps retain their established behavior. Nothing skips a migration merely because its ledger row exists.

The default lock timeout is 30 seconds and statement timeout 120 seconds. Explicit positive integer millisecond overrides are `MIGRATION_LOCK_TIMEOUT_MS` and `MIGRATION_STATEMENT_TIMEOUT_MS`, each capped at one hour. A timeout rolls the entire batch back. A disconnected checked-out client is discarded; it cannot leave a reusable connection in an aborted transaction. The CLI prints filenames/digests or a fixed failure event/SQLSTATE, without connection URLs, SQL text or failing-row contents.

There is no down migration and no new migration number. Reserved 007/008 stay absent.

## Executable local procedure

Use an owned disposable PostgreSQL 17.11 cluster and the repository's installed, pinned Node dependencies. Set `TEST_DATABASE_URL` only inside that isolated execution environment, then run:

```sh
pnpm --filter @accesslobby/api build
node infra/scripts/production-migration-rehearsal.mjs
```

The helper refuses a non-loopback database or a server version other than 17.11. Loopback alone does not establish disposable ownership; the invoking operator must create the throwaway cluster. This run used the existing native 17.11 wrapper, which creates and removes its own temporary cluster. The helper creates and removes only its randomized schema, previous-source checkout and local API processes. It never receives production data or secrets.

The selected previous commit must be present in the checkout; CI needs full history or an explicit fetch of that exact source. A missing commit or dependency-graph mismatch produces a failed report rather than substituting a mocked or current binary.

The rehearsal compiles the actual previous source from a local Git archive and the candidate source using their verified-identical package/lock graph. It runs the previous compiled migration CLI, then creates synthetic local identities and ordinary first-party records through that previous API: organization/membership, independent approved review, queued activation job, restricted app grant and an actual recorded-session ending/history. The proof and active registry rows used to reach those isolated states are explicitly synthetic; DNS, IAM provisioning and private activation do not run.

It then:

1. Injects a late SQL error in memory and verifies the complete prior schema, ledger, sequences, data and immutable history survive rollback.
2. Runs the actual candidate migration CLI and two simultaneous candidate CLI reruns, then compares the complete fingerprints.
3. Starts the candidate API on the preserved database and verifies common reads plus the new readiness/access projections.
4. Starts the actual previous API binary on the same retained schema, verifies common reads and history, and confirms a candidate-only projection is unavailable.
5. Starts the candidate again and verifies the same durable people, roles, grants and history.
6. Runs focused native database cases for real lock waiting/serialization, bounded lock timeout, terminated-backend transaction rollback, clean connection recovery and a complete retry.

The report contains hashes/counts, never identity subjects, session IDs, bearer/receipt/cookie values or row bodies. API probe authentication is synthetic local RS256 with 300 second tokens. It is not staging signing or a claim about the live IAM configuration.

## Rollback boundaries

Retain the existing 001–006/009–017 schema and history when switching the tested API binaries. Stop the previous migration job before starting a new one: the historical 8f63578 migrator does not participate in the new advisory lock. Do not start competing old/new migration jobs or infer that rolling an image back should run SQL in reverse.

Common bearer API compatibility does not establish every old/new client combination. In particular, the old API lacks the candidate's exact core-portal receipt issuance exception. Receipt-backed new web cookies deliberately contain no legacy top-level bearer; an old web reader denies them and needs fresh authentication. The independently owned receipt/web rollback lane must qualify the actual supported ordering, genuine client behavior and unavailable-version behavior. This API rehearsal does not replace that gate.

The old release also lacks current operator authentication race fixes. A successful local compatibility probe does not waive those defects or designate 8f63578 as a production security fallback. A release decision must select a qualified rollback artifact and record its security/session limitations. Actual pinned container-image, staging/operator, restore and production promotion results remain separate.

## Evidence

The final local run on 28 November 2026, 19:44:08.590–19:44:13.654 UTC, passes all nine rehearsal checks on native PostgreSQL 17.11. The focused native runner cases and retained 010→017 upgrade pass six tests with zero skips; the five new runner cases are also invoked inside the rehearsal, so these counts overlap. Independent review of the runner found no blocker and repeated those six database tests successfully.

The previous-binary switch plus common-read/data verification took 370ms locally; candidate resumption plus verification took 377ms. These are isolated fixture measurements, not production RTOs. Schema/data/ledger fingerprints match before and after the late failure, concurrent reruns and binary round trip. All owned runtime/schema/source-copy cleanup checks pass.

`report.json` binds the observed dirty candidate to its API source/binary hashes and the executable rehearsal hash. The fifteen-file SQL manifest digest is `5940dd554ba32fe32910b02475c3b29917e70dc8151623fa1ce673cbb6bc560a`; reserved 007/008 remain absent. Exact-head CI, actual immutable-image rollback and live operational acceptance are separate gates owned by the coordinator/operator lane.
