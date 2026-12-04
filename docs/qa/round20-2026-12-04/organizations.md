# Round20 organization, operator and owner workflow review

Reviewed source: `2ef8d757799d0f64acb7ce8b6209649fc17104ce`, tree
`821cc5819e11b873939f3a8ae4f94ade5b9c71c4`. This is a finite source review of
existing package7 and its owner-application boundary. No new reproducible
material defect was established, so runtime source and policies are unchanged.
Previously accepted tests were not rerun for a new success count.

| Area inspected | Existing source control retained | Qualification limit |
|---|---|---|
| Organization membership | `apps/api/src/organizations.ts` serializes organization writers, checks the actor's current membership, locks participating people in UUID order, and requires another active owner before removing or demoting an owner. | Source inspection; no installed role change or last-owner exercise. |
| Invitation response | Both `organizations.ts` and `invitation-links.ts` recheck current authentication and the invitation deadline after their membership/decision/event work, so their transaction can roll back together. The recipient is derived from verified identity. | Existing native PostgreSQL regressions in `identity-invitation-completion.integration.test.ts` are prior evidence, not newly executed here. |
| Invitation replacement | `organization-invitation-action.ts` checks an exact current outbox record; creation uses the existing locked invitation predicate and produces a distinct seven-day invitation rather than reviving the old one. | No invitation, replacement or message was created. |
| Bounded member and invitation views | `organization-workspace.ts` derives viewer authority separately from displayed rows, limits pages to25, validates supported filters and keeps ordinary members out of manager invitation views. | Source inspection; no estate count or installed journey claim. |
| Native organization and review actions | `context-action.ts` and `admin-action.ts` retain Round19 completed-response checks, exact target/form validation, same-origin POST and an unconfirmed outcome without automatic write replay. | The completed-response controls were already qualified in Round19; they are not a new fix. |
| Owner application lifecycle | `application-lifecycle.ts` preserves stable ownership/client identity, checks configuration hashes, uses immutable command idempotency, clears proof on changes, serializes pending-request quota and writes audit atomically. | Registration state is distinct from consumer usability and application admission. |
| Owner progress and platform authority | `owner-application-progress.ts` projects recorded prerequisites and explicitly reports `freshDnsChecked:false` and `consumerUsabilityChecked:false`. Organization roles confer no platform operator grant. | An active registry row, recorded approval or queued activation does not prove callback success. |
| Database waiting | `database.ts` configures production statement/lock timeouts of5000ms, query timeout6000ms and pool connection timeout5000ms. The absence of a redundant local timeout in `InvitationLinksStore` is not evidence of an unbounded production query. | No timeout patch or altered limit was justified. |

Existing source tests remain the relevant references:
`organizations.integration.test.ts`, `organization-workspace.integration.test.ts`,
`identity-invitation-completion.integration.test.ts`,
`application-lifecycle.integration.test.ts`,
`production-owner-authorization.test.ts`, `context-action.test.ts`,
`organization-invitation-action.test.ts` and `admin-action.test.ts`.
Those references describe coverage; this review does not claim a new execution.

Installed acceptance still needs a deliberately selected compatible installation
and a fresh owned ordinary account/browser fixture. Its scope includes invitation
accept/decline/revoke, role and last-owner controls, membership removal and context
refresh, denied ordinary/organization-role operator access, and the already
defined operator mutation/session/application journeys. Existing grants and
legitimate data must remain preserved; an owned fixture's cleanup must follow
its observed state rather than historical counts.

Activation `9057fab6-36be-4ece-a58b-85fd8666f72b` remains succeeded on attempt1;
it was not requeued. The historical consumer callback502 remains unresolved.
No selected pin, host, database, IAM, WordPress, mail, grant, role, schema or
dependency changed. Production remains **NO_GO**.
