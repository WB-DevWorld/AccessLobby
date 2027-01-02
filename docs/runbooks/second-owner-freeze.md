# An organization without a second owner is frozen

[Runbooks](README.md) · Decision [OWN-006](../handoff/decisions/OWN-006.md)

Every organization needs two owners. The first 90 days may pass with one. After its date (`organizations.owners_due_at`) the API freezes it within about five minutes. This page is for the operator who is asked about it, and for whoever installs releases.

## Somebody asks why their organization is frozen

1. Open the organization in the operator console, then **Suspension**. If it says that the organization is also frozen, it has no second owner. If it says **Suspended**, an operator decided that: see the reason there.
2. Ask an owner to open the organization's page in AccessLobby. It shows the people who can become owner, and a form to invite somebody.
3. As soon as a second person is owner, everything works again. Nobody at AccessLobby has to do anything.
4. No owner can be reached? An administrator can [ask to become an owner](company-owner-rescue.md), also while the organization is frozen.

Never make somebody owner in the database to help, and never lift a freeze by hand: **Lift suspension** does not end it.

## Before a release is installed that freezes organizations

List how many organizations have one owner, and tell the project owner the number. The first install starts 90 days for each of them. Reminders are shown in AccessLobby. Owners also get them by email, 60, 30, 14, 7 and 1 days before, if the deployment has a mail account and the owner has signed in since the release with migration 104. Set up the mail account before the first date comes, and tell owners who have not signed in yourself.

## Before going back to a release without the rule

The older release honours a freeze but shows no way to end it. First stop the newer API, then lift every freeze, as the database owner and in one transaction:

```sql
UPDATE organizations SET owners_frozen_at = NULL, owners_unfrozen_at = clock_timestamp(),
  status = CASE WHEN organization_suspended_by_operator(id) THEN 'suspended' ELSE 'active' END
WHERE owners_frozen_at IS NOT NULL;
```

Going back to a release without migration 104's emails? Also run `DELETE FROM organization_owner_addresses;`, because nothing would remove old addresses any more.

The dates stay. When the newer release comes back, organizations whose date has passed are frozen again.
