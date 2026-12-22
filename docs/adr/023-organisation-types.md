# ADR 023 — Organisation types: one shared kind, self-described until verified

Status: **Accepted — 11 December 2026** for the points in "Owner decision" below. Every other choice in this record is an open decision (section 7); its default applies until the owner decides. Written against main `a610a43`. This record itself changes no code, contract or live setting. Implemented in [PR #158](https://github.com/WB-DevWorld/AccessLobby/pull/158) (migration `019_organisation_types.sql`); see **Implementation** below, which supersedes the sketch names in sections 4 and 5. Builds on ADR 006 and ADR 007. Relates to issue #11. The code spells the entity `organization`; this record follows the code for field and route names.

## Owner decision

On 11 December 2026 the owner approved this design: "yes, as described above. and build it as soon as possible so that Matlao and other peer apps can start using it." The accepted points are:

1. AccessLobby's shared organisation type uses ten types. They are business, sole proprietor, nonprofit/NGO, educational institution (school or training centre), association, cooperative, community organisation, government institution, project organisation and informal group.
2. A separate **industry or business category** field records what the organisation does (for example, salon). Whether it is free-form or chosen from a list remains open (decision 12).
3. Supplier, marketplace seller, logistics company, warehouse partner and agency are peer-local roles or relationships, not types.
4. Each type carries a status that is either self-described or verified.
5. Household and family types come later, once safeguarding rules exist.
6. Matlao uses option A now. It records a self-described value in Matlao, and copies it to AccessLobby later only with the organisation owner's confirmation.

**Later owner decision, 12 December 2026 (09:08 Accra time):** "Individual and organisation verifications are handled by ZeroTrust Verify. Even other peer app send the task or the individuals and organisations to ZeroTrust Verify for verification and background checks." This resolves decision 8: ZeroTrust Verify is the ratified verifier. AccessLobby does not verify organisations or people and runs no KYC, KYB or background checks. The verifier-only write path that sets `pending`, `verified` or `rejected` is proposed in [ADR 024 section 6](024-moderation-boundary.md#6-verification-through-zerotrust-verify) and is not built. Its open decisions are ADR 024 decisions 19–24.

## Implementation (PR #158, 12 December 2026)

[PR #158](https://github.com/WB-DevWorld/AccessLobby/pull/158) implements the accepted points with the open-decision defaults: optional at creation (4), owner only (5), negotiated v0.2 with v0.1 unchanged (6), no peer write path (7), only `self_described` until a verifier exists (8), reset on change (9), and free-text category (12). Country (10) and the verification path (8) are **not built**. Where this section and the sketches in sections 4 and 5 differ, this section is authoritative.

- **Migration `019_organisation_types.sql`.** It adds columns to `organizations`. `organization_type` is NULL or one of the ten codes in section 3. `business_category` is NULL or trimmed text of 2–80 characters with no control characters. `type_status` is `self_described` (default), `pending`, `verified` or `rejected`. `type_declared_by` and `type_declared_at` record the declaration. A non-default status requires a type. A type always has a declarer and a time. Existing organizations keep a NULL type.
- **Codes.** Codes use the code base's US spelling: `community_organization` and `project_organization`. They are part of the v0.2 contract and **must not change**. Matlao (WB-DevWorld/ContentDomains, `apps/api/src/auth/organization-types.ts`) already stores exactly these ten codes and reads memberships v0.1 only.
- **API.** `POST /v1/organizations` accepts optional `organizationType` and `businessCategory`. Unknown keys are refused. The owner-only, first-party `PATCH /v1/organizations/{id}/profile` takes exactly `organizationType` and `businessCategory`, and `null` clears either one. Optional `expected` carries the two values the person was looking at; when they are no longer current the change is refused with `409 stale_organization_profile` (added 22 December 2026). A type change resets `typeStatus` to `self_described`. Administrators and members receive `403 membership_permission_denied`.
- **Audit.** `organization_events` records `organization.type_declared`, `organization.type_cleared` and `organization.category_changed`, with the owner as actor and no target person.
- **Peers.** `GET /v1/my-organizations` with `x-accesslobby-memberships-contract: accesslobby.memberships.v0.2` returns `"contract":"accesslobby.memberships.v0.2"`. Each organization adds flat `organizationStatus`, `organizationType`, `typeStatus` and `businessCategory` fields. Without the header, or with `accesslobby.memberships.v0.1`, the response is exactly v0.1. Any other value returns `400 unsupported_memberships_contract`. Nothing is added to OIDC tokens or `/v1/me`.
- **Organization status in v0.2 (engineering decision, 12 December 2026).** `organizationStatus` is `active` or `suspended`; `closed` is reserved and not emitted. v0.1 still silently omits suspended organizations. v0.2 includes the person's active memberships in suspended organizations with `organizationStatus: "suspended"`, so a peer can show an honest state instead of a vanished membership. A peer must treat a suspended organization as **no authority to act** for it. Adding this now avoids a v0.3 later. See [ADR 024](https://github.com/WB-DevWorld/AccessLobby/pull/160) (proposed moderation boundary, PR #160) for who may suspend an organization; no route writes `organizations.status` yet.
- **Superseded sketch names.** `kind`, `kind_declared_by`, `kind_declared_at` and `kind_verification` became `organization_type`, `type_declared_by`, `type_declared_at` and `type_status`. The nested JSON `kind: { value, verification, … }` became flat fields. The example header `x-accesslobby-memberships: 2` became the full contract string above. The events `organization.kind_declared` and `organization.kind_changed` became the three events above. The verification fields and events in section 4 remain a future design.

## In plain English

A person can create or join organisations, but today an organisation has only a name.

This proposal adds one small shared field, the organisation **kind**, which every connected app reads the same way. It uses the ten types already proposed in the owner's private source discussions (business, sole proprietor, nonprofit, school and so on). A separate industry or business category field says what the organisation does, such as "salon". Roles such as "supplier" stay in each app.

A kind is shown as **self-described** until a separate verification service confirms it. The proposed default is that only an organisation owner can set or change it (decision 5, open).

Matlao, a separate peer, needs a type now. It should store a self-described answer using the same values, then offer to copy it to AccessLobby with the owner's confirmation.

## 1. Problem and current state

| Where | What exists |
| --- | --- |
| `apps/api/migrations/003_organizations.sql` | `organizations` has `id`, `name`, `status`, `created_by`, `created_at`. No type. `organization_events.actor_person_id` is `NOT NULL`. |
| `apps/api/src/organizations.ts` | `create` accepts a name only. `activeMemberships` returns `id`, `name`, `role`. Only owners change roles. |
| `apps/api/src/main.ts` `GET /v1/my-organizations`; `examples/reference-consumer/memberships.mjs` | Self-scoped `accesslobby.memberships.v0.1` (ADR 007). The reference consumer requires that exact contract string. |
| ADR 006, `docs/account-types-and-workflows.md` | Organisations are flat and self-asserted. Creating one implies no legal verification. |
| `docs/integration-contract-v0.1.md` | "`/v1/me` remains exactly v0.1; no organization, role or current-context claim is added to it or to OIDC tokens." |
| `docs/ACCESSLOBBY-BROADER-ROADMAP-STATUS.md` B37, `docs/ui/01-PRODUCT-SURFACE-BOUNDARIES.md` | AccessLobby may display assurance supplied by an authoritative owner, but must not become the KYC/KYB or evidence engine. The verification owner is not ratified. |

## 2. Prior direction to reconcile

The owner's private source discussions (not in this repository) already discussed organisation types. None was recorded as an approved decision before 11 December. The owner decision above accepts the reconciliation below.

- **P1, a later roadmap discussion:** ten types, listed in section 3, which need different levels of legal verification. It separated relationships: organization creator, AccessLobby organization owner, legal business owner, authorized representative, controller, employee, contractor, member and guest. It called the current owner/administrator/member model an appropriate start.
- **P2, an earlier design discussion:** an `organizations` table with `type`, `legal_name`, `trading_name`, `country`, `registration_number` and `verification_status`. A separate `organization_profiles` table held description, industry, website, logo, address and contacts. Onboarding asked for name, country, organization type, "your role" and a separate "business category". Its types were business, supplier, school, ngo, agency, warehouse_partner, logistics_company, marketplace_seller, internal_team, family (later), government_unit (later) and other.
- **P3, a commerce discussion:** a peer's commerce policy may use context derived from AccessLobby, such as "organization member?" and "organization type?". The policy itself stays specific to the merchant.

P2 mixes structural kinds with business roles and industries. This record adopts P1 as the shared kind. It treats P2's other entries as categories or peer-local roles, as shown below.

## 3. What belongs in AccessLobby and what stays in a peer

**AccessLobby: kind**, a short, stable structural category, plus the owner-approved **industry or business category**, a short shared description of what the organisation does (salon, hardware retail). **Peer: roles and detailed domain data**, such as being a supplier or seller in that product, catalogues, finer sub-categories and policies. AccessLobby must not become every peer's business database.

| Option | Pros | Cons |
| --- | --- | --- |
| 1. Free text | Nothing to design | Cannot be compared, verified or translated |
| 2. Fixed AccessLobby list for everything (like P2) | One answer | Absorbs every peer's categories and roles; "supplier" is a relationship, not a property of the body |
| **3. Fixed top-level kind and shared business category in AccessLobby; peer-local roles and finer detail** | Small shared answer, consistent with P1, P2's separate business category, and P3 | Two questions to explain to people |
| 4. External taxonomy (ISIC, NAICS) | International standard | Classifies economic activity (wrong axis); hundreds of codes |

**Accepted: option 3, with P1's ten types as version 1.** A peer may still record ISIC codes or finer categories in its own data.

| Value (from P1) | Label shown to people |
| --- | --- |
| `business` | Business or company (for example, a hardware retailer) |
| `sole_proprietor` | Just me, such as an independent hairdresser, registered or not |
| `nonprofit` | Charity, NGO or nonprofit |
| `educational_institution` | School or training centre |
| `association` | Professional or trade association |
| `cooperative` | Cooperative of producers or traders |
| `community_organization` | Local community group |
| `government_institution` | Government body or public agency |
| `project_organization` | Temporary project or initiative |
| `informal_group` | Small team without incorporation |

**Where P2's types go:**
- `school` maps to `educational_institution`, `ngo` to `nonprofit` and `government_unit` to `government_institution`.
- `supplier`, `marketplace_seller`, `logistics_company`, `warehouse_partner` and a commercial `agency` are peer-local roles or relationships on top of a kind (accepted). A public agency is `government_institution`.
- `internal_team` is an operator designation, not a self-description, so it is excluded.
- `family` is deferred. `docs/account-types-and-workflows.md` already requires consent, membership and safeguarding rules for households.
- P1 has no `other` and no religious-body type (decision 3).

**Other P2 fields:** `country` is an optional self-described field (decision 10) because a kind is read differently in each jurisdiction. `legal_name` and `registration_number` are verification claims, so they belong to the verifier. Industry becomes the shared business category. The other profile fields (website, logo, address and contacts) stay out of scope and need their own decision. The existing `name` remains the self-asserted display or trading name.

**P1 relationships:** an AccessLobby `owner` who declares a kind is **not** thereby the legal business owner, authorized representative or controller. Proving those is verification work. Employee, contractor and guest remain peer-local or future relationships.

## 4. Self-described and verified

### Data model sketch

*Superseded naming: see **Implementation** above. Kept as the original proposal.*

Add the following additive, nullable columns to `organizations` in the next free migration. ADR 022 may also claim a number, so coordinate before choosing it.

```text
kind                 text NULL  CHECK (kind IN (<version 1 list>))
kind_declared_by     uuid NULL  REFERENCES persons(id)
kind_declared_at     timestamptz NULL
kind_verification    text NOT NULL DEFAULT 'self_described'
                     CHECK (kind_verification IN ('self_described','pending','verified','rejected'))
                     CHECK (kind IS NOT NULL OR kind_verification = 'self_described')
kind_verified_by     text NULL  -- registered verification-provider identifier
kind_verified_at     timestamptz NULL
kind_evidence_ref    text NULL  -- opaque reference issued by the verifier
country              text NULL  -- ISO 3166-1 alpha-2, self-described (decision 10)
business_category    text NULL  -- accepted field; free text or list value (decision 12)
```

The business category is a description, not a trust claim. It carries no verification state.

AccessLobby stores **no** documents, registration numbers or certificates, only the verifier's opaque reference.

### Rules

- **Who can change it:** only an active `owner`, through a first-party `accesslobby-web` route. The route uses the existing row lock and live membership check. Administrators and members can read the kind but cannot change it.
- **A change resets trust.** Setting a different kind or country returns the kind to `self_described` and clears the verified fields. A verification never carries over to a new claim. Any future rename route must do the same.
- **Only a verifier moves state.** `pending`, `verified` and `rejected` are set only through a protected server-to-server path that a registered verification provider uses. Neither a browser nor a peer can set them. This path is **not built**. The owner ratified ZeroTrust Verify as the verifier on 12 December 2026 (decision 8), and the proposed write contract is in ADR 024 section 6. Until it is built, every kind is `self_described`.
- **Audit:** record each change in `organization_events`. The proposed actions were `organization.kind_declared`, `organization.kind_changed` (superseded by `organization.type_declared`, `organization.type_cleared` and `organization.category_changed`; see **Implementation**), `organization.kind_verification_requested`, `organization.kind_verified`, `organization.kind_verification_rejected` and `organization.kind_verification_withdrawn`. A provider event has no person actor. It therefore needs a nullable actor plus an `actor_provider` column, or a separate provider event table.
- **No effect on AccessLobby authority.** Membership powers, application admission and operator roles do not depend on the kind. As P3 envisaged, a peer may use the kind together with its verification state as one input to its own policy. The policy and its decision stay in the peer.

### How peers receive it

Add the kind to the self-scoped membership projection, as a negotiated `accesslobby.memberships.v0.2`. A peer opts in with a request header (sketched as `x-accesslobby-memberships: 2`; implemented as `x-accesslobby-memberships-contract: accesslobby.memberships.v0.2`, see **Implementation**). Without the header, the response stays exactly v0.1, which the reference consumer requires.

Original sketch (superseded by the flat fields in **Implementation**; `country` is not built):

```json
{ "id": "…", "name": "self-asserted name", "role": "owner",
  "country": "GH", "businessCategory": "Hair salon",
  "kind": { "value": "nonprofit", "verification": "self_described",
            "verifiedBy": null, "verifiedAt": null } }
```

The kind never appears in OIDC tokens or in `/v1/me`, which remains `accesslobby.identity.v0.1`. The projection stays self-scoped. Peers label `self_described` values as such. The name stays self-asserted even when the kind is verified.

## 5. Matlao now, and migration later

**Now (option A, accepted):**

1. Matlao asks what the business does and stores the answer locally (salon and so on). This answer later maps to the shared business category.
2. Optionally, Matlao asks what kind of organisation it is. It offers exactly the version 1 values and labels in section 3, and stores the answer locally with `source = self_described_in_matlao`.
3. Matlao may suggest a kind from its category (for example, school → `educational_institution`). The person must confirm it, because a salon can be `sole_proprietor`, `business` or `informal_group`.
4. Matlao shows the value as "self-described" and grants nothing because of it.

Same values make a later move a copy, not a translation. Waiting (option B) blocks Matlao with no gain in trust.

**When AccessLobby ships the field:**

- Matlao requests v0.2. When AccessLobby has a kind or business category, that value is the shared answer. Matlao keeps any finer detail locally.
- If AccessLobby's kind is null and the person's projected role is `owner`, Matlao **offers** to save its local values. It links to an AccessLobby confirmation page with the value as a suggestion. The owner confirms there, and AccessLobby records the owner as declarer.
- If the two values differ, Matlao shows both and asks the owner. It never overwrites AccessLobby and never copies anything silently. Non-owners see the value read-only.

## 6. Ghana and Nigeria

- **Ghana:** the Office of the Registrar of Companies (ORC), which replaced the Registrar-General's Department under the Companies Act, 2019 (Act 992), registers companies and business names. Schools, NGOs and cooperatives also deal with sector bodies.
- **Nigeria:** the Corporate Affairs Commission (CAC), under CAMA 2020, registers companies and business names. It also registers incorporated trustees, which many NGOs and religious bodies use. Cooperatives register separately.
- **Who owns the details:** registration bodies, number formats and lookups belong to the verifier, not AccessLobby.
- **Informal businesses** include many traders, salons, artisans and community groups. P1 already anticipates them with `sole_proprietor` and `informal_group`. They must be able to choose a kind and remain `self_described` indefinitely. AccessLobby requires no registration number and has no feature gated on `verified`. Peers decide what verification they need for their own risk.
- **Wording:** plain labels that fit a small phone screen; translations later.

## 7. Effort and owner decisions

Estimates are in focused engineering days. They exclude review wait, CI time and staging.

| Component | Range |
| --- | --- |
| Migration: columns, checks, event actor change, rollback note | 0.5–1 |
| API: owner-only set route, kind in detail, contexts and admin directory | 1–2 |
| Business category field and validation | 0.5–1 (more if decision 12 selects a list) |
| Projection v0.2 negotiation, contract text, reference consumer update | 1–1.5 |
| Web: optional kind at creation, owner change form, "Self-described" badge, admin read-only display, browser-smoke ID list | 1.5–3 |
| Tests (see below) | 1.5–2.5 |
| Documentation and memory | 0.5 |
| **Total without verification** | **6.5–11.5** |
| Verification provider path | 3–5, estimated in ADR 024 phase 2 now that decision 8 names ZeroTrust Verify |

Tests cover non-owner refusal (403), reset on change, check constraints, v0.1 unchanged, v0.2 shape, `/v1/me` and tokens unchanged, audit rows, and that neither a browser nor a peer can set a verification state.

Rollback: deploy the previous binary and leave the additive columns in place. Do not drop them after real data exists (as in ADR 006).

Decisions 1, 2 and 11 are **accepted**, and decision 8 was decided on 12 December 2026. The others remain **open**.

| # | Decision | Recommendation | Alternative | Default if undecided |
| --- | --- | --- | --- | --- |
| 1 | Taxonomy approach | **Accepted:** option 3, with a shared kind and a business category; roles stay with peers | — | — |
| 2 | Version 1 kind list | **Accepted:** P1's ten values, extended only by amending this ADR; `family` later, with safeguarding | — | — |
| 3 | `other` and religious bodies | No `other`; religious bodies choose `nonprofit` or `association`; review after real use | Add `other` and `religious_body` | Not added |
| 4 | Required at creation? | Optional, prompted; null means "not stated" | Required for new organisations | Optional |
| 5 | Who may set or change it | Owner only | Owner and administrator | Owner only |
| 6 | Delivery to peers | Negotiated `memberships.v0.2`; v0.1 unchanged | Optional field inside v0.1 (the contract allows additive fields) | v0.2 |
| 7 | Peer write path | None; peer links to an AccessLobby confirmation page | Peer write API using the owner's token plus explicit consent | None |
| 8 | Verification owner | **Decided 12 December 2026:** ZeroTrust Verify (see the later owner decision above; write path proposed in ADR 024) | — | — |
| 9 | Change after verification | Reset to `self_described`, audited | Lock the kind until re-verification | Reset |
| 10 | Country | Optional self-described `country` with the kind | Leave country to the verifier | Optional field |
| 11 | Matlao interim | **Accepted:** option A, using the version 1 values and the self-described label; copy only with owner confirmation | — | — |
| 12 | Business category format | Short free text (2–80 characters) now; a list can be added later without losing data | A fixed AccessLobby list | Free text |
