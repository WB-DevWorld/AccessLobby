# ORG-APP-001

**21 December 2026 UTC · Implemented in source · Owner request (21 December 18:59 UTC); the owner chose on 21 December 19:31 UTC that registration asks "me or my organization" · Organizations can own apps**

- **Problem.** Apps belonged only to the person who registered them. When that person left a company, the company could not manage its own app and the person still could (audit EX03, CETECH handover).
- **Decision.** Migration `030_organization_owned_applications` adds `applications.owner_organization_id`. For an organization's app, its active owners and administrators manage it while the organization is active; the registering person manages it only through such a role. `owner_person_id` stays as the accountable requester (review independence, activation authority). Personal apps are unchanged. One predicate and one locking check (`src/application-managers.ts`) replace every owner equality check. The configuration hash includes the organization only for organization apps, so existing reviews stay valid.
- **Alternatives.** A per-app manager list (more to administer, and still orphaned when people leave); copying ownership to each person (no single source of truth).
- **Risks and reversal.** Lock order is application, then organization, then membership; organization writers never lock applications. Reverse by clearing the column (apps return to their registrants) and the previous API image.
