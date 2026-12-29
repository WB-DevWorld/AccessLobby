# Backup, restore and rollback

Back up **both** Keycloak and AccessLobby PostgreSQL independently with encrypted off-host retention and tested credentials. Realm JSON is configuration, not a backup of users, events or sessions. Capture a consistent `pg_dump -Fc` from each database; verify nonzero output and archive checksums outside the service host. Backups and recovery access must not depend on AccessLobby login.

Restore drill: create isolated empty staging databases; restore each dump with `pg_restore --clean --if-exists --no-owner` to its corresponding store; launch the pinned IAM and API versions against these isolated copies without public routing; verify person/link counts, issuer mapping and login with a test account. Never restore production dumps into a public test endpoint. Record date, source backup ID, checksum, versions, test results and elapsed recovery time.

To lose less than the time between two backups, both databases can also [go back to a chosen minute](three-server-production.md#go-back-to-a-chosen-minute), on one server or three. Not switched on anywhere yet.

## Never restore over the database in use

Restore into a **new, empty database beside it**, check that, then swap the names. `pg_restore --clean --if-exists` removes only what the backup itself contains, and it goes on after an error. We tried it on 25 December 2026 with our own migrations and small test data, on a throwaway PostgreSQL 16:

| Restored over the database in use | What happened |
| --- | --- |
| A backup from an older release than the one installed | 48 errors. **No row came back:** newer tables point at the older ones, so these could not be replaced. The next deployment ran without an error and hid it |
| A backup file that was cut short | An error, and the table of people was **empty** afterwards |
| The backup of another database | **Success**, exit code 0. Its tables stood beside ours, and nothing of ours was restored |

The first backup restored into a new, empty database was complete, and the newer migrations ran on it without an error.

1. Make the new database from `template0`, with a name that says the time of the backup.
2. Restore into it, with the [error output kept away from logs](#a-failed-restore-prints-peoples-data). Any error means: delete it and try another backup. Do not repair it by hand.
3. Compare the list of **all** tables with the release that made the backup, and the number of people, apps and links with what you expect. Look for one person you know.
4. Rename the database in use to `<name>_before_<time>`, and the new one to `<name>`. Keep the old one until all is well.
5. **Deploy the application again before anyone uses it.** Our backups hold no database users and no permissions. The API's own database user has no rights on the restored tables until the release's migration job has run ([SEC-002](../handoff/DECISIONS_LOG.md#sec-002)), and a plain restart does not run it. On an empty server the deployment also makes that user. We rehearsed this on simulated servers with three-server production on 25 December 2026, not on one server.

If you must use `pg_restore` on a database that holds data, add `--single-transaction --exit-on-error`: with a cut file, all test data stayed.

## A failed restore prints people's data

When a row is refused, `pg_restore` prints it: names, addresses and all. PostgreSQL writes it to its own log too. Tried on 27 December 2026 with invented people on PostgreSQL 16.

- Add `2>/dev/null; echo "exit $?"` and go by the exit code. To learn more, let only the start of the **first** error through: `2>&1 | grep -m1 -oE '^pg_restore: error: (COPY failed for table "[^"]+"|could not execute query)'`. Keep the `-m1`. A person's text can hold a line break and then imitate an error line; without `-m1` an invented name came through in our trial of 28 December.
- Keep the rows out of the server's log too. Put `PGOPTIONS='-c log_min_messages=fatal'` before `pg_restore`, signed in as the database administrator. It counts for this one restore and changes no setting of the server. In our four trials the log then held no person: a refused row and a value of the wrong type, each with an ordinary backup and one made with `--inserts`. `log_error_verbosity=terse`, our first advice, still let people through in three of the four.
- Never show or copy a whole log after a failed load. Look at its size and the exit code first. A terminal, a build log and the record of an AI session are copies too.
- If it happened: say so at once, name every copy, and delete them with the owner's yes.

Not tried: what Dokploy's restore window shows after an error.

## After a restore, repeat what people stopped

A backup also brings back permissions that people withdrew, accounts they asked to delete ([RST-002](../handoff/decisions/RST-002.md)), staff who were removed and access that was ended ([RST-003](../handoff/decisions/RST-003.md)) after it was taken. Accounts that were waiting to be joined ([MRG-001](../handoff/decisions/MRG-001.md)) are stopped by `apply` and counted as `mergesStopped`: people may have stopped them since. These steps belong to every restore of the AccessLobby database that people use. A drill in an isolated copy can leave them out.

1. **Close the door, keep the API running.** Stop `web` and `iam-gateway`, on both servers if there are two. Nobody can change anything now.
2. **Take the record from the damaged database**, before anything replaces it. On the server, as an administrator:

   ```sh
   umask 077
   docker exec <api container> node /app/apps/api/dist/restore-record-cli.js take > restore-record.json
   ```

   It only reads. If it fails, try the live copy, or a server that still has the data. With no readable copy there is no record: go on without it, and follow the last paragraph of this section.
3. **Restore**, as in the runbook of that installation, and [beside the database in use](#never-restore-over-the-database-in-use). Deploy with `OUTSIDE_APPS_ENABLED=false`, whatever it was. Stop `web` and `iam-gateway` again as soon as the deployment ends.
4. **Look first, then apply.** `<ID>` is the AccessLobby ID of an active identity operator, `<ticket>` the reference of this restore:

   ```sh
   docker exec -i <api container> node /app/apps/api/dist/restore-record-cli.js check --operator <ID> --reference <ticket> < restore-record.json
   docker exec -i <api container> node /app/apps/api/dist/restore-record-cli.js apply --operator <ID> --reference <ticket> < restore-record.json
   ```

   `check` changes nothing. `apply` does everything or nothing, and can be repeated.
5. **Decide what is listed under `needsAttention`,** before anyone can sign in.

   | Listed | Meaning | What to do |
   | --- | --- | --- |
   | `last_owner` | This person was removed or lost the owner role, but is the only owner the backup knows. The handover to somebody else is lost | Suspend the person's account until the organization's new owner is confirmed and in place, then run `apply` again |
   | `last_platform_owner` | The same for the last platform owner | Give the role to the right person, then run `apply` again |
   | `current_operator` | An account to suspend still holds an operator role | Check the role, revoke it, then run `apply` again |
   | `other_open_request` | The person has another open deletion request | Handle that one |
   | `app_without_key` | The app's removed key is gone again, and the backup does not know its newer one. The app cannot sign people in | Ask its manager to add the current key |
   | `suspended_app` | This app was suspended and the backup has it active | Suspend it again in the console |
   | `merge_to_repeat` | This person had joined this account into another one, and the backup has both open again | Nothing is unsafe. Tell the person that both accounts are back and that they can join them again |
   | `merge_undone` | This person had undone joining their accounts, but the backup has this account closed | Ask the person to undo it again, from either account, within the days shown there |

6. **Compare the end dates of operator roles by hand** at `/admin/operators`. The record repeats what ended, not a date that was brought forward and has not come yet, and nothing that was given: new members, higher roles and new keys since the backup must be given again. A record that says `suspendedOrganizationsIncluded: false` was made before [ORG-003](../handoff/decisions/ORG-003.md); then compare the suspended organizations at `/admin/organizations` too. A record made by a release before RST-003 says `accessIncluded: false`; then also compare every operator role, and tell organization owners to check their members and access.
7. **Decline every open request at `/admin/owner-requests`** as soon as the console works again. The backup may bring back a request that an owner or administrator had already stopped ([OWN-003](../handoff/decisions/OWN-003.md)). The administrator can ask again.
8. Start `iam-gateway` and `web`, check one sign-in, and put `OUTSIDE_APPS_ENABLED` back with the next deployment if the owner had opened it.
9. **Remove the sign-in accounts again.** The restored sign-in service holds them once more. They wait at `/admin/deletion-requests`, under removals that are not confirmed ([steps](account-deletion.md)).
10. Delete `restore-record.json`. It holds IDs and dates, no names.

**Without a record**, keep outside apps switched off until the owner decides, and go through the deletion and suspension tickets since the time of the backup.

Rehearse: `node --import tsx --test test/restore-*.integration.test.ts` in `apps/api`, with `TEST_DATABASE_URL`. Add `RESTORE_REHEARSAL_TOOLS=pg_dump` to use the real backup tools.

## Rollback

Rollback: retain previous image digests and versioned migrations. Confirm compatibility of the previous binary with new schema before rolling back. No destructive migration is allowed without a rehearsed restoration and owner decision. If identity service fails, isolate ingress, retain audit/log evidence, restore from out-of-band access and requalify login and peer authorization before traffic returns.

## Existing Dokploy producer-log association

This is a read of existing records, not a capture, provider request or restore.
Official Dokploy `v0.31.1`, commit
`68dd5fa59d2218dc39c1e732e3c72c426293839c`, emits the intended rclone target and
its deployment `logPath` to control-plane stdout before executing a database
backup. The [five-file pinned source review](../qa/round22-2026-12-04/producer-reference.json)
records exact Git blobs, SHA256 values and line references. This upstream
expectation is not proof that the installed handler or retained logs match.

Through existing private operator custody, select only an already observed
IAM/identity backup execution. Bind its exact `backupId` to `deploymentId`,
`logPath` and recorded execution interval/status. Then inspect the already
running Dokploy control-plane container's existing stdout for a companion
record with that **same exact logPath**. Its `rcloneCommand` contains the
intended bucket/key; `containerSearch` describes the source service. Compare
those privately with the existing selected-object inventory and observed native
container/service. The deployment-log appName is not the compose-parent object
folder. Require one complete, unique companion record; cut or mixed fields do
not establish the join. Do not invent a key or substitute today's mutable
configuration.

Use one preselected historical window per execution, at most120seconds of log
time and200lines, with a64KiB output cap and20second wall limit. Base the window
on the recorded execution, not a schedule or assumed current date. Keep any
excerpt only in existing private operator custody with0700parent/0600file modes;
raw commands, keys, endpoints, paths and possible additional credentials do not
belong in Git or public returns. Pino-pretty can emit colored multiline fields;
a JSON-only filter can miss the record. Missing, ambiguous, rotated or truncated
records are an explicit unresolved result; do not automatically widen the
window, tail, target container or search scope.

Return only categorical association/mismatch facts, safe existing job/deployment
IDs and actual UTC observations. A command-emission match is **not** a stage exit,
checksum, upload receipt, privacy proof or trusted capture attestation. No such
actual association has yet been observed. Original anonymous400 inspection
refusal and absent retained downloads remain unchanged: no probe replay,
bucket-root listing, retention, capture or download follows from this read.
Corresponding-store restore, fresh login and untouched rollback remain separate.
