# Limits on sign-in attempts

How AccessLobby slows down password guessing, and how it keeps those limits from locking the real person out. For operators and support. Requests to the API have [their own budgets](request-budgets.md).

## The limits

| Where | What is counted | Limit | What the person sees |
| --- | --- | --- | --- |
| Gateway | Sign-in posts, per address | 30 a minute, 10 more at once | A short "try again" answer (429) |
| Gateway | Password reset requests, per address | 5 a minute, 5 more at once | The same |
| Gateway | Sign-up posts, per address | 20 a minute, 20 more at once | The same |
| Gateway | Sign-up posts, everyone together | 120 a minute, 30 more at once | The same |
| Keycloak | Wrong passwords, per account | After 30, the account waits 1 minute; the wait grows to at most 15 minutes | The ordinary "wrong username or password" message |

The gateway's limits are in [`infra/iam-gateway/default.conf`](../../infra/iam-gateway/default.conf). Keycloak's come from the realm: only the switch is in our template, the numbers are its defaults (read on 26.8.4).

**On two servers** ([three-server production](three-server-production.md)) each gateway counts by itself and takes half of each number a minute, rounded down (2 a minute for password resets). The "more at once" part stays whole on each, so that several people behind one address can still sign in at the same moment. `API_COPIES` sets the number of servers, and `infra/iam-gateway/40-share-limits.sh` divides at every start. Keycloak's limit per account is shared by both servers and is not divided.

## Locking someone else out on purpose

- No account is ever locked for good. The longest wait is 15 minutes, and wrong tries are forgotten 12 hours after the last one.
- Thirty wrong tries are needed first, and one address is held back by the gateway.
- Someone who is already signed in stays signed in; the wait only affects new password sign-ins.
- An operator can end a wait at once: in the private sign-in console, open the person and clear their failed sign-ins.
- Repeated waits on one account show in the sign-in records, which are kept for 90 days.

## Changing a limit

Change the gateway file or the realm template with its reconcile step, update this page in the same pull request, and check on staging that an ordinary sign-in still works.

## Why the limits cover every password

People enter a password only on the sign-in page. No app in AccessLobby's realm may take one directly, and the settings job checks that at every install ([SEC-009](../handoff/decisions/SEC-009.md)).
