# ADR021: AccessLobby's own authentication

Status: accepted owner policy; reconciliation implementation candidate.
**Changed 22 December 2026 by [SSO-001](../handoff/decisions/SSO-001.md):** companies the owner approves
may sign their staff in with the company's own system. Everything else below still holds.
Effective owner decision: 29 November 2026. Source change: 2 December 2026.

AccessLobby is an independent identity platform. Its accounts authenticate
through its own service. External upstream identity providers, including
social login, hidden brokers, link-only providers and external user-storage
authentication, are excluded. This is a product policy, not an administrator's
optional switch. Earlier optional-provider suggestions are superseded.

The existing realm reconciler now reads the unfiltered identity-provider
inventory and user-storage component inventory before its existing realm
update and again before reporting success. It accepts only an exact empty
JSON array with JSON whitespace. One provider row is sufficient to refuse;
the read includes disabled, hidden and organization-associated providers.
Unreadable or malformed inventories fail closed with categorical errors.
It never deletes providers, migrates users, changes SMTP or creates credentials.
Its native administration session uses a private temporary configuration and
removes that state on exit without changing the caller's home.

The fresh import explicitly contains no identity providers or provider mappers.
The guard runs in the existing native reconciliation CI step. Process tests
cover refusal before writes, changes observed after the update, unavailable
inventories and private CLI state cleanup. Actual engine CI is a separate gate.

These reads are observations around reconciliation, not an atomic policy lock
on future native-admin changes. They do not audit arbitrary custom
authenticators, native code or compromised administrators. A configured
provider blocks reconciliation for review; this source change authorizes no
automatic deletion or live policy change.

Destination apps retain quiet embedded AccessLobby authentication, app branding
and peer-local authorization. WordPress hybrid migration remains protected.
This policy adds no new SSO realm topology, signup mode or MFA method, and no
live policy acceptance is inferred from a source merge.
