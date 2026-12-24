# Project origins and early choices

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Project history](PROJECT_HISTORY.md) · [Decisions](decisions/README.md) · [Glossary](GLOSSARY.md)

Why AccessLobby exists and what was decided before this repository explains it. The repository begins on 24 September 2026; this page covers what came before, the pause in October and the push in late November.

**Sources.** Private working papers of the owner, read on 24 December 2026 and summarised without private details. Readers cannot open them. Everything here is therefore **HISTORICAL** unless marked. Where a decision record exists, that record is the authority.

## Why it exists

- A planning list of 2024, under an earlier name, already held Keycloak, sign-in by email and phone, and one sign-in for WordPress sites. None of it was built then.
- On 31 May 2026 the owner described the product by its present name: one sign-in for many apps on an open-source engine, with every app keeping its own accounts and permissions so that it can be separated later.
- On 4 July the owner asked for two things at once: signing in should feel like part of the app a person is using, and AccessLobby should be an independent product that outside companies can use.
- In September it was given priority because the apps were drifting towards different ways of signing in.

## Early conflicts and how they ended

| Question | Answer | Recorded in |
| --- | --- | --- |
| Is Keycloak the product or a part? | A replaceable engine inside it | [ADR 001](../adr/001-iam-and-identity.md) |
| One sign-in, or each app its own? | One sign-in; apps keep local accounts and permissions and can detach | [Ownership](../../OWNERSHIP.md) |
| What identifies a person? | A permanent ID, never an email address | [Product boundaries](../../PROJECT-CONSTITUTION.md) |
| One realm or many? | One for our own apps in each environment, for now | [ADR 002](../adr/002-realm-and-contract.md) |
| Does AccessLobby verify identities and score risk? | No, a specialist service does | [ADR 024](../adr/024-moderation-boundary.md) |
| Is paying the same as having access? | No; payments stay with commerce services | [Account workflows](../account-types-and-workflows.md) |
| How do apps learn that a session ended? | They ask, using session receipts | [ADR 022](../adr/022-session-following-receipts.md) |
| Who holds the structure of a company? | AccessLobby | [UNIT-001](decisions/UNIT-001.md) |

## Ideas that were rejected or postponed

The reasons are **INFERRED** from the papers.

- *Keycloak as the whole product.* The engine must stay replaceable.
- *A password system in every app.* It defeats the purpose.
- *AccessLobby decides every permission in every app.* Those rules belong to the app.
- *A second identity authority.* There would be two sources of truth.
- *All search, verification and risk work inside AccessLobby.* Too broad; narrowed to finding apps.
- *A realm for every app, company or country.* Not as a starting point.
- *Every sign-in method in the first version.* Postponed, then added one by one.

## Why Keycloak, and what else was considered

In July 2026 the owner accepted a recommendation to use Keycloak as the engine inside an independent product: open sign-in standards, a theme for each app, passkeys, two-step sign-in, sessions and more than one server. In August the choice was looked at again and kept. When exactly OpenID Connect was preferred to SAML, and why, is **UNKNOWN**.

A comparison of 20 December 2026 confirmed it. Its rankings are engineering judgement. **Check versions, licences and limits again before relying on any row.**

| Sign-in engine | For | Against or caution |
| --- | --- | --- |
| Keycloak (chosen) | Already connected, broad standards, Apache 2.0 licence | Keep our own changes small |
| Ory Kratos with Hydra | Best alternative for fully custom journeys | Several parts to join and run |
| ZITADEL | Strong in company administration | AGPL licence; test moving accounts |
| Logto | Attractive for TypeScript teams | The open edition has limits |
| authentik | Useful for staff sign-in | Older multi-tenancy was being removed |
| Janssen, WSO2 | Broad enterprise suites | Only for a specific need that pays for the move |
| Better Auth, Auth.js, SuperTokens | Sign-in inside one app | A new password store in every app |
| `oidc-provider` | Build your own in Node.js | Recovery and account journeys are left to you |

| Permission engine | When it would fit |
| --- | --- |
| Our own checks and SQL (chosen) | The default |
| CASL or Casbin | Local role checks begin to repeat |
| OpenFGA | Inherited permissions become costly in SQL |
| SpiceDB | A check must see a change made a moment ago |
| Cerbos | One attribute rule must govern single items and lists |
| OPA or Cedar | Policy needs its own release and tests |

The conclusion then: keep Keycloak as the only sign-in engine, keep our own contracts, issuer address and person records so that it can be replaced, and add at most one permission engine, only for a proven need. A move is hard for two reasons: passwords may not move between engines, and accounts from two issuers must never be joined by email. Two days later `oidc-provider` was chosen for the separate door for outside companies ([EXT-001](decisions/EXT-001.md)); it uses the same accounts and is not running.

## October and most of November

The repository has no commit between 2 October and 23 November 2026 (**VERIFIED** in Git). One conversation in that time asked whether outside customers could connect their own software. The answer was yes by design, but not before privacy and consent were settled; that happened on 22 December ([PRV-001](decisions/PRV-001.md)). Why work paused is **UNKNOWN**.

## The 72-hour mission, 28 November to 5 December

- **Aim.** A release ready for production within 72 hours of active work, without lowering any gate.
- **Result.** At the last measurement on 3 December about 27 hours were used. Of 60 work packages 16 had passed, 38 had not run, 2 were blocked, 1 had failed and 3 were postponed. The answer for production was no.
- **What worked.** Source, checks, publication, installation and human acceptance were reported separately, and the mission said no instead of moving its gates.
- **What did not.** Finished work did not reach the installed app: on 5 December staging was 98 commits behind. Recovery and tests by real people were unproven. Record-keeping took a large part of the effort (**INFERRED**).
- **What came of it.** Small releases that can be undone, and one record joining source, image, installed settings and accepted behaviour. That is the [delivery flow](ARCHITECTURE.md#delivery-flow) of today.

The details are in the [mission archive](../production-readiness/README.md).

## Principles agreed on 29 November

| # | Principle | Later change |
| --- | --- | --- |
| 1 | AccessLobby is an independent identity product; its engine is internal | |
| 2 | It signs in its own accounts, without outside providers | Staff of companies the owner approves ([SSO-001](decisions/SSO-001.md), off) |
| 3 | A sign-in method is shown only when it works | |
| 4 | Our own apps must use it, and their branding leads | [ADR 029](../adr/029-sending-app-leads-sign-in.md) |
| 5 | Outside apps may offer it beside other ways, or alone | Twelve rules first ([PRV-001](decisions/PRV-001.md)) |
| 6 | One sign-in avoids typing a password again; access checks still apply | 30 days on a device if chosen ([ADR 025](../adr/025-long-sessions-per-app-length-and-step-up.md)); longer app sessions ([SES-008](decisions/SES-008.md)) |
| 7 | The same email address never joins two accounts | |
| 8 | Identity, membership, access, entitlement, consent and permission are different things | |
| 9 | Words are true; never claim "signed out everywhere" unless it is | EA-021 in the [experience audit](../ui/EXPERIENCE-AUDIT.md) |
| 10 | Changing organization in one place does not silently change other apps | A person picks what an app sees ([ORG-001](decisions/ORG-001.md)) |
| 11 | Common tasks are obvious, advanced ones can be found, consequences are always visible | [Design reference](../ui/DESIGN-REFERENCE.md) |
| 12 | Design for six people: visitor, individual, member, administrator, app owner, operator | |
| 13 | The accessibility target is WCAG 2.2 AA | [Assessment](STANDARDS_ASSESSMENT.md#quality) |
| 14 | Loading, empty, refused and failed are shown honestly | |
| 15 | Finding things respects permissions and is not consent to profiling | [INS-001](decisions/INS-001.md) |
| 16 | Accepted, built, installed and checked are recorded separately | [Lesson 15](LESSONS_LEARNED.md#releases-and-servers) |

Shortened and grouped from 23 points.

## Questions still open

Asked in September 2026. That they are still open is **INFERRED** from searching this repository's documents.

- Seats and access in bulk for organizations, and licences supplied by a commerce service.
- Who owns search across all products, and whether there will be a separate launcher.
- How long an app that is offline may rely on an earlier sign-in.
- How two accounts of one person could be merged.
- What to do with organizations that nobody has claimed.
- Issuers and keys in several regions of the world.

## Proposals not started

From the engineering plan of 21 December. The owner parked these six ([STATUS.md](STATUS.md) says if that changed). They are proposals, not promises.

| ID | Aim |
| --- | --- |
| EX11 | Reusable tests that show how a connected app behaves, and what it does not promise |
| EX12 | Work begun under one account cannot be saved under another |
| EX13 | Apps that missed a notice, or were restored from a backup, catch up before they resume |
| EX14 | A dated access report that separates our rules from what apps have confirmed |
| EX15 | Prove allowed and refused publishing with real roles in a first connected app |
| EX16 | Decide between two real companies' needs with independent evidence |
