# Joining two accounts of one person

Decision: [MRG-001](../handoff/decisions/MRG-001.md). People do this themselves at `/accounts/merge`. An operator never joins, confirms or undoes a merge for somebody.

## Before opening

1. The mail account works and the mail worker is healthy ([ADR 037](../adr/037-private-mail-worker.md)). Both accounts are warned by email, and nothing starts without it.
2. A support address is set, because somebody who did not ask for a merge needs a person to write to.
3. The privacy notice and the help page say that two accounts can be joined.
4. On staging, one real merge with two test accounts: both emails arrive, an owner stops one, a second one is completed and undone. The seven days cannot be shortened by a setting, so start this in time.
5. **DonLoft's files** ([issue 346](https://github.com/WB-DevWorld/AccessLobby/issues/346)). Personal files in DonLoft cannot move to another account, and DonLoft deletes them 30 days after the account is deleted. Look at step 4 on that installation, with an account that has used DonLoft: it must say "Download your DonLoft files first". Release `0a93b41c` does not. Do not switch on without it, unless DonLoft has written in the issue that files can be moved. Then tell DonLoft there before you switch on.
6. For production, the owner's own yes.

Then set `ACCOUNT_MERGE_ENABLED=true` for that installation and deploy. The API and the website read the same variable.

## Questions people ask

| Question | Answer |
| --- | --- |
| "I did not ask for this" | Stop it at `/accounts/merge` from either account, then change the password. If they cannot sign in, an operator suspends the account: a suspended account cannot be joined |
| "I cannot sign in to the other account" | They recover it first ([account recovery](account-recovery.md)). Nobody joins accounts on a name or email address |
| "It stopped by itself" | The page says why. Most often the closing account was used in a new app or joined an organization, or a warning email could not be sent |
| "I want my old account back" | Within 30 days they undo it themselves, from either account. Later it is gone |
| "My files are gone" | Within the 30 days they undo it, sign in to the app with the old account and download them. After the old account is deleted, only the app can say what is left |
| "My orders are missing" | They are still in that app, under the old account. AccessLobby cannot move them. The app's own support can |

An operator who opens a closed account finds it suspended with the reference `account-merge:<ID>`. Re-enabling it is refused (`merged_person`), because the memberships would stay in the other account.

## After 30 days

The old account appears under **Deletion requests** like any other. Follow [account deletion](account-deletion.md). Its organizations and apps have already moved.

## When something fails

The API works through due merges every five minutes, each one completely or not at all. A failure is logged as `account.merge_step_failed` with the merge's ID and no personal data, and is tried again. To stop new merges at once, set the variable to `false` and deploy: people can still stop and undo.
