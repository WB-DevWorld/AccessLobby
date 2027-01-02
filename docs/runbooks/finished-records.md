# Finished records: the daily clean-up

[Runbooks](README.md) · [Decision RET-001](../handoff/decisions/RET-001.md)

Once a day at 04:30 UTC the mail worker removes records that have done their work. It does this with or without a mail account, and never because it was started or installed. It is **off unless `FINISHED_RECORD_REMOVAL_ENABLED=true`**. Staging has it on. Production needs the owner's yes, as every release does.

## What goes, and when

| Record | Removed | What always stays |
| --- | --- | --- |
| A person's own session history, and the markers that make a repeated "end this session" harmless (also the operator's) | 30 days after it happened | |
| A question to an app's managers ([ENT-001](../handoff/decisions/ENT-001.md)) | 30 days after a no, or 30 days after its own 30 days ran out | One answered with a yes: managers see that name beside the person they let in |
| A request for access in an organization, with its reason and note ([AREQ-001](../handoff/decisions/AREQ-001.md)) | 12 months after a no, a cancellation or its end date; for a yes, 12 months after the access it gave has ended | Open requests, and a yes whose access lasts |
| A notice of a changed right, and its delivery ([EVT-001](../handoff/decisions/EVT-001.md)) | 12 months after the change | A notice that an app has not received, the newest of each stream, and one that proves a departure |
| A finished activation job | 12 months after it finished | The newest job of each app, the job an app was activated by, and every job that waits or runs |

Administrator actions inside Keycloak are kept for 12 months too. Keycloak removes older ones itself; `reconcile-realm.sh` sets that at every install, whatever the switch says.

The periods are in the database (migration 105). No setting, caller or date shortens them.

**Kept on purpose:** the general history ([HIS-001](../handoff/decisions/HIS-001.md) has its own setting), what each AI request cost, changes to an app's settings, account recovery and the joining of two accounts. They are evidence, and their period is the owner's choice.

## Count what is due

Reads only. It also runs on a release from before migration 105, so you can count before an install:

```sql
SELECT
  (SELECT count(*) FROM account_security_events WHERE occurred_at < now() - interval '30 days')
  + (SELECT count(*) FROM account_session_endings WHERE ended_at < now() - interval '30 days')
  + (SELECT count(*) FROM console_session_endings WHERE ended_at < now() - interval '30 days') AS sessions,
  (SELECT count(*) FROM application_entry_requests r
    WHERE (r.declined_at < now() - interval '30 days' OR (r.declined_at IS NULL AND r.requested_at < now() - interval '60 days'))
      AND NOT EXISTS (SELECT 1 FROM application_grants g WHERE g.application_id = r.application_id
        AND g.person_id = r.person_id AND g.granted_at >= r.requested_at)) AS entry_requests,
  (SELECT count(*) FROM organization_access_requests r LEFT JOIN organization_assignments a ON a.id = r.assignment_id
    WHERE CASE WHEN r.state = 'requested' THEN r.expires_at
      ELSE greatest(r.decided_at, least(a.ended_at, a.expires_at)) END < now() - interval '12 months') AS access_requests,
  (SELECT count(*) FROM authority_events e
    JOIN authority_streams s ON s.scope_kind = e.scope_kind AND s.scope_id = e.scope_id AND s.revision > e.revision
    WHERE e.recorded_at < now() - interval '12 months'
      AND NOT EXISTS (SELECT 1 FROM authority_event_deliveries d WHERE d.event_id = e.id AND d.status <> 'delivered')
      AND NOT EXISTS (SELECT 1 FROM organization_departure_apps x WHERE x.notice_event_id = e.id)) AS notices,
  (SELECT count(*) FROM application_activation_jobs j
    WHERE j.status IN ('succeeded', 'failed') AND j.updated_at < now() - interval '12 months'
      AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.activation_job_id = j.id)
      AND EXISTS (SELECT 1 FROM application_activation_jobs n WHERE n.application_id = j.application_id
        AND (n.created_at, n.id) > (j.created_at, j.id))) AS jobs;
```

`sessions` adds up three tables. The same count inside the mail worker's container: `node dist/finished-records.js --count`. If a number surprises you, leave the switch off and find out why first.

## Switch it on or off

Set `FINISHED_RECORD_REMOVAL_ENABLED` to `true` or `false` in the service's environment in Dokploy and redeploy the same release. Any other value stops the mail worker with a message. On staging the installer sets it: change `SWITCHES` in `infra/operations/staging_autoinstall.py` instead. The worker's first log line says `finishedRecordRemoval` true or false.

## Run it by hand

With the switch on, in the mail worker's container: `node dist/finished-records.js --remove`. It prints what was due, what it removed and what is due afterwards, which should be 0 for every kind. The daily run writes `finishedRecordsRemoved` with its counts to the log. Neither names a person or an app.

## Going back

An older release runs on the same database, and no restore is needed. Removed records are gone: they exist only in backups, until those expire.
