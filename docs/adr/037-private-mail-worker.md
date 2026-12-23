# ADR 037 — A private worker sends AccessLobby's own emails

Status: **Implemented in source — 22 December 2026.** Written for organization invitations by email ([INV-001](../handoff/decisions/INV-001.md)). Follows the shape of the activation worker ([ADR 034](034-activation-from-the-operator-console.md)).

## In plain English

- Until now every email came from Keycloak: confirm your address, reset your password. Keycloak cannot send an organization's invitation to someone who has no account.
- A small **mail worker** now runs next to the API. It has no web address and no port. The API writes an invitation to the database; the worker picks it up within about ten seconds and sends it.
- Only the worker holds the mail account. The public API cannot read it, so a fault in the API does not hand over the mailbox.
- Without a mail account the worker still runs and says so. Invitations are then shared as links, and the page tells the organization that no email was sent.

## Decision

1. **Separate service, same image.** `mail-worker` in `compose.dokploy.yaml` runs `node dist/mail-worker.js` with the API's least-privilege database role. It joins `backend` and its own outbound bridge `mail-egress`. CI and the staging runtime inspector refuse anything else on that bridge.
2. **The database is the queue.** An attempt is recorded before sending. A crash can delay an email or, rarely, repeat it, but never loop on it. Five attempts, spaced over about two and a half hours, then the page says the email could not be sent.
3. **Encrypted or not at all.** Port 587 with STARTTLS or 465, TLS 1.2 or later, and a valid certificate. The worker never sends the account or a message without them.
4. **Limits.** 60 emails an hour for the whole deployment (`MAIL_MAX_PER_HOUR`) and 5 a day to one address across all organizations. An email over the limit waits and shows as waiting, so an inviter cannot learn that others invited the same address.
5. **Quiet logs.** States and invitation IDs only: never an address, a link, a host or the mail server's text.
6. **Reusable sender.** `apps/api/src/mail-sender.ts` knows nothing about invitations. A later kind of email adds its own queue and wording, sent by this worker.

## Alternatives

- **The API sends mail itself.** Refused: the API is the internet-facing part, and it would hold the mailbox password and need a way out to the internet.
- **Keycloak's organization invitations.** They create Keycloak organizations and memberships. AccessLobby's organizations live in its own database on purpose, and the two would drift apart.
- **Read the mail account out of Keycloak.** Keycloak masks the password, and a service that could read it would need realm administration rights.
- **A mail provider's web API.** Ties AccessLobby to one provider. SMTP works with any.

## Risks and reversal

- The worker's mail account can send as AccessLobby's sender address. Give it its own alias, so it can be stopped without stopping sign-in emails.
- "Sent" means the mail server accepted the message, not that it was read or even delivered. Bounces are not tracked.
- One new dependency, `nodemailer` 10.6.7: it has no dependencies of its own, and `pnpm audit` reports no advisory.
- Reverse: remove the `MAIL_*` values and redeploy (emails stop, links keep working), or install the previous release (it ignores the new tables).
