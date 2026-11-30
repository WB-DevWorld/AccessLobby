# Native login counter qualification

`monitor.py` counts the first-party realm's `LOGIN_ERROR` events from the last
five minutes. A quiet zero is meaningful only when the native event policy
records that type. `eventsEnabled:true` alone is insufficient: a nonempty
explicit event-type selection can exclude `LOGIN_ERROR`.

The fixed query now returns `loginErrorsRecorded` as well as `eventsEnabled`
and `loginErrors`. Both booleans must be exactly true before a count can pass.
An empty explicit selection retains Keycloak's save-by-default behavior, which
includes `LOGIN_ERROR` in the pinned source. An explicit selection must contain
`LOGIN_ERROR`. Exclusion, disabled events or a missing realm fails with
`iam_login_events_disabled_or_missing`; unavailable schema or grants also fails.
This check observes policy; it does not enable or change a live event policy.

The pinned 26.8.2 source archive at commit
`e514445f9dcdabc5bdcf67cab56c1e49655de067` maps the native tables and columns below.
Its `EventBuilder.sendNow` checks the explicit event-type selection, and
`EventType.LOGIN_ERROR` is save-by-default. These source observations do not
establish runtime acceptance for either deployed engine.

| Native table | Monitor column SELECT grants |
|---|---|
| `realm` | `id`, `name`, `events_enabled` |
| `realm_enabled_event_types` | `realm_id`, `value` |
| `event_entity` | `realm_id`, `type`, `event_time` |

A dedicated monitoring login also needs database `CONNECT` and schema `USAGE`.
It needs no IAM credential, table-wide SELECT, table write, operator role,
`credential`, `user_entity` or `client` read. Preserve the protected service and
passfile setup and the fixed read-only transaction/statement timeout.

## Existing owned native rehearsal

The existing `iam-database-recovery.mjs` driver now names its wholly disposable
realm `accesslobby-first-party` so it can import the exact `LOGIN_SQL` from
`monitor.py` without changing the query or fabricating native tables. Unique
labeled containers, databases, private inputs and loopback ports still bound
the entire fixture. The original fresh Code+PKCE, durable identity, two-store
backup/restore, key/client/role preservation and rollback assertions remain.

Before backup and after candidate restore, a bounded probe:

1. Creates a unique temporary PostgreSQL login with only the column grants
   above, no membership or administrative powers, a read-only default and a
   five-second statement timeout.
2. Opens a genuine separate connection as that login, begins `READ ONLY`,
   checks effective restrictions and executes the imported fixed query.
3. Sets and reads back the owned realm's event policy with empty types,
   explicit `LOGOUT`, then explicit `LOGIN_ERROR`. The aggregate must allow the
   default and included policies and refuse the explicit exclusion.
4. Submits one newly generated incorrect password for the existing owned user
   in a fresh browser context through the real native Code+PKCE login form.
   The exact native password refusal must be visible, and the five-minute
   counter must increase by exactly one within the bounded readback window.
5. Closes the reader, drops only its generated role/grants and independently
   confirms that role is absent before returning success.

All event-policy configurations use `eventsEnabled:true`, expiration 600
seconds, no event listeners, and disabled administrator-event recording. The
final explicit types are `['LOGIN_ERROR']`. These are owned fixture settings,
not instructions to change the live realm. No mail or alert is sent.

Native `GET events/config` expands an empty stored type selection into its
save-by-default event names on both supported engines. The probe independently
checks the exact stored rows through its existing column grants. For the empty
branch it also requires a bounded, unique native-name projection containing
`LOGIN_ERROR`; explicit `LOGOUT` and `LOGIN_ERROR` projections remain exact.
Failures retain only an allowlisted monitoring stage and category, including
the original failed stage when subsequent owned cleanup also fails.

When the independently verified baseline image is supplied, the before probe
runs on 26.7.4 and the restored probe runs on the actual candidate 26.8.2. The
report records per-stage aggregate counts, fixed-SQL hash, restriction booleans,
exact fixture policy and cleanup. It retains no password, token, role name,
subject, session identifier, event details or contact value.

The local component tests do not execute this native rehearsal. Accept a new
source only after its actual native CI report passes both monitoring checks
and all existing recovery/cleanup checks. The older synthetic IAM storage
fixture remains storage/query component evidence. Neither result establishes
live monitoring, scheduling, inbox delivery, incident response or production
acceptance.
