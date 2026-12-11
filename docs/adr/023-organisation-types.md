# ADR 023 — Organisation types: one shared kind, self-described until verified

Status: **Proposed — 11 December 2026.** Design record written against main `a610a43`. It changes no code, migration, contract or live setting. Builds on ADR 006 and ADR 007. Relates to issue #11. The code spells the entity `organization`; this record follows the code for field and route names.

## In plain English

A person can create or join organisations, but today an organisation has only a name.

This proposal adds one small shared field, the organisation **kind** (sole proprietor, company, nonprofit, school and so on), which every connected app reads the same way. Apps keep their own business categories, such as "salon".

A kind is shown as **self-described** until a separate verification service confirms it. Only an organisation owner can set or change it.

Matlao needs a type now. It should store its own answer, label it self-described and use the same kind values, so that it can later offer to copy the answer to AccessLobby with the owner's confirmation.

## 1. Problem and current state

| Where | What exists |
| --- | --- |
| `apps/api/migrations/003_organizations.sql` | `organizations` has `id`, `name`, `status`, `created_by`, `created_at`. No type. `organization_events.actor_person_id` is `NOT NULL`. |
| `apps/api/src/organizations.ts` | `create` accepts a name only. `activeMemberships` returns `id`, `name`, `role`. Only owners change roles. |
| `apps/api/src/main.ts`, `GET /v1/my-organizations` | Returns contract `accesslobby.memberships.v0.1`, resolved from the caller's own token (ADR 007). |
| `examples/reference-consumer/memberships.mjs` | Requires the exact contract string `accesslobby.memberships.v0.1` and validates `id`, `name`, `role`. |
| ADR 006, `docs/account-types-and-workflows.md` | Organisations are flat and self-asserted. Creating one implies no legal verification. |
| `docs/integration-contract-v0.1.md` | "`/v1/me` remains exactly v0.1; no organization, role or current-context claim is added to it or to OIDC tokens." |
| `docs/ACCESSLOBBY-BROADER-ROADMAP-STATUS.md` B37, `docs/ui/01-PRODUCT-SURFACE-BOUNDARIES.md` | AccessLobby may display assurance supplied by an authoritative owner, but must not become the KYC/KYB or evidence engine. The verification owner is not ratified. |

The owner has said an account is an individual or an organisation, of several types. Matlao, a separate peer, needs a type now.

## 2. What belongs in AccessLobby and what stays in a peer

**AccessLobby: kind**, a short, stable structural category. **Peer: category**, what the organisation does in that product (salon, bakery, tutoring). Categories are domain data; each peer owns its own, and AccessLobby must not become every peer's business database.

| Option | Pros | Cons |
| --- | --- | --- |
| 1. Free text | Nothing to design | Peers cannot compare or verify it. Spelling variants appear. It cannot be translated. |
| 2. Fixed AccessLobby list for everything | One answer | AccessLobby would absorb every peer's business categories and change whenever a peer adds one. |
| **3. Fixed top-level kind in AccessLobby, peer-local categories** | Small shared answer. Peers stay free and can map their categories to a kind. | Two fields to explain to people. |
| 4. External taxonomy (ISIC, NAICS) | International standard | It classifies economic activity, not the sort of body, which is the wrong axis. It has hundreds of codes. NAICS is North American. |

**Recommendation: option 3.** A peer may still record ISIC codes in its own data if it needs them.

Proposed kinds, version 1:

| Value | Label shown to people |
| --- | --- |
| `sole_proprietor` | My own business, registered or not |
| `company` | Company |
| `nonprofit` | Charity, NGO or nonprofit |
| `education` | School, college or training provider |
| `government` | Government body |
| `religious` | Church, mosque or other religious body |
| `cooperative` | Cooperative |
| `other` | Something else |

Some values are sectors, not legal forms; a private school can also be a company. People choose the best description and the verifier holds registration details. A legal-form field could be added later if verification needs it. Null means "not stated".

## 3. Self-described and verified

### Data model sketch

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
```

AccessLobby stores **no** documents, registration numbers or certificates, only the verifier's opaque reference.

### Rules

- **Who can change it:** only an active `owner`, through a first-party `accesslobby-web` route. The route uses the existing row lock and live membership check. Administrators and members can read the kind but cannot change it.
- **A change resets trust.** Setting a different kind returns it to `self_described` and clears the verified fields. A verification never carries over to a new claim. Any future rename route must do the same.
- **Only a verifier moves state.** `pending`, `verified` and `rejected` are set only through a protected server-to-server path that a registered verification provider uses. Neither a browser nor a peer can set them. This path is **not built** until the owner ratifies the verification owner (decision 7). Until then, every kind is `self_described`.
- **Audit:** record each change in `organization_events`. The actions are `organization.kind_declared`, `organization.kind_changed`, `organization.kind_verification_requested`, `organization.kind_verified`, `organization.kind_verification_rejected` and `organization.kind_verification_withdrawn`. A provider event has no person actor. It therefore needs a nullable actor plus an `actor_provider` column, or a separate provider event table.
- **No effect on authority.** Membership powers, application admission and operator roles do not depend on the kind. Peers must not derive permissions from it.

### How peers receive it

Add the kind to the self-scoped membership projection, as a negotiated `accesslobby.memberships.v0.2`. A peer opts in with a request header (for example, `x-accesslobby-memberships: 2`). Without the header, the response stays exactly v0.1, which the reference consumer requires.

```json
{ "id": "…", "name": "self-asserted name", "role": "owner",
  "kind": { "value": "nonprofit", "verification": "self_described",
            "verifiedBy": null, "verifiedAt": null } }
```

The kind never appears in OIDC tokens or in `/v1/me`, which remains `accesslobby.identity.v0.1`. The projection stays self-scoped, so a peer learns only about organisations to which the signed-in person belongs. A peer shows `self_described` values with that label and never presents them as verified. The name remains self-asserted even when the kind is verified. Name verification is a separate question.

## 4. Matlao now, and migration later

**Now (option A, made forward compatible):**

1. Matlao asks what the business does and stores that as its own category (salon and so on).
2. Optionally, Matlao asks what kind of organisation it is. It offers exactly the version 1 values and labels above, and stores the answer locally with `source = self_described_in_matlao`.
3. Matlao may suggest a kind from its category (for example, school → `education`). The person must confirm it, because a salon can be a sole proprietor or a company.
4. Matlao shows the value as "self-described" and grants nothing because of it.

Same values make a later move a copy, not a translation. Waiting (option B) blocks Matlao with no gain in trust.

**When AccessLobby ships the field:**

- Matlao requests v0.2. When AccessLobby has a kind, that value is the shared answer. Matlao displays it and keeps its own category.
- AccessLobby's kind may be null while Matlao holds a local value, and the person's projected role may be `owner`. In that case Matlao **offers** to save the value to AccessLobby. It links to an AccessLobby confirmation page with the value as a suggestion. AccessLobby checks the suggestion against the list. The owner confirms on AccessLobby, and AccessLobby writes the value with the owner as declarer.
- If the two values differ, Matlao shows both and asks the owner. It never overwrites AccessLobby and never copies anything silently. Non-owners see the value read-only.

## 5. Ghana and Nigeria

- **Ghana:** the Office of the Registrar of Companies (ORC), which replaced the Registrar-General's Department under the Companies Act, 2019 (Act 992), registers companies and business names. Schools, NGOs and cooperatives also deal with sector bodies.
- **Nigeria:** the Corporate Affairs Commission (CAC), under CAMA 2020, registers companies and business names. It also registers incorporated trustees, which many NGOs and religious bodies use. Cooperatives register separately.
- **Who owns the details:** registration bodies, number formats and lookups belong to the verifier, not AccessLobby. The verifier must also record any registry that confirms a record only partially.
- **Informal businesses** include many traders, salons, artisans and associations. They must be able to choose a kind and remain `self_described` indefinitely. AccessLobby requires no registration number and has no feature gated on `verified`. Peers decide what verification they need for their own risk.
- **Wording:** plain labels that fit a small phone screen; translations later.

## 6. Effort and owner decisions

Estimates are in focused engineering days. They exclude review wait, CI time and staging.

| Component | Range |
| --- | --- |
| Migration: columns, checks, event actor change, rollback note | 0.5–1 |
| API: owner-only set route, kind in detail, contexts and admin directory | 1–2 |
| Projection v0.2 negotiation, contract text, reference consumer update | 1–1.5 |
| Web: optional kind at creation, owner change form, "Self-described" badge, admin read-only display, browser-smoke ID list | 1.5–3 |
| Tests (see below) | 1.5–2.5 |
| Documentation and memory | 0.5 |
| **Total without verification** | **6–10.5** |
| Verification provider path | Not estimable until decision 7 and a provider contract exist |

The tests cover these cases: non-owner refusal (403), the reset on change, the database check constraints, v0.1 output unchanged, v0.2 shape, `/v1/me` and tokens unchanged, audit rows, and that no verification state can be set from the browser or a peer.

Rollback: deploy the previous binary and leave the additive columns in place. Do not drop them after real data exists (as in ADR 006).

| # | Decision | Recommendation | Alternative | Default if undecided |
| --- | --- | --- | --- | --- |
| 1 | Taxonomy approach | Option 3: shared kind plus peer categories | Option 2 | Option 3 |
| 2 | Version 1 kind list | The eight values above, extended only by amending this ADR | Add `partnership` and `association` now | The eight values |
| 3 | Required at creation? | Optional, prompted; null means "not stated" | Required for new organisations | Optional |
| 4 | Who may set or change it | Owner only | Owner and administrator | Owner only |
| 5 | Delivery to peers | Negotiated `memberships.v0.2`; v0.1 unchanged | Optional field inside v0.1 (the contract allows additive fields) | v0.2 |
| 6 | Peer write path | None; peer links to an AccessLobby confirmation page | Peer write API using the owner's token plus explicit consent | None |
| 7 | Verification owner | Ratify a separate verification peer (ZeroTrust Verify is the recommended candidate, roadmap B37) | Operator manual review recording an evidence reference | Only `self_described` until ratified |
| 8 | Change after verification | Reset to `self_described`, audited | Lock the kind until re-verification | Reset |
| 9 | Matlao interim | Option A with the version 1 values and the self-described label | Option B: wait | Option A |
