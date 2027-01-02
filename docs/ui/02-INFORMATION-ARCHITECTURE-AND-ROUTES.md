# Information architecture and route map

## Navigation model

The authenticated product shell should support:

### Primary identity navigation

- Overview
- Identity
- Recovery
- Security
- Apps & Access
- Privacy

### Secondary navigation

- Help
- Account menu
- Theme control
- Notifications placeholder only when a real notification source exists

Navigation items whose products are not implemented must be hidden, disabled with an honest explanation, or protected by explicit feature flags.

## Route plan

| Route | Product page | Initial state | Data authority |
|---|---|---|---|
| `/` | Public AccessLobby landing/sign-in | Existing; restyle without breaking auth | Existing OIDC handoff |
| `/products` | The seven product families and what works today | Public ([PRD-002](../handoff/decisions/PRD-002.md)) | `apps/web/lib/products.ts` |
| `/directory` | Public app directory, search by name | Public ([DIR-001](../handoff/decisions/DIR-001.md)) | `GET /v1/public/applications`; `GET /v1/applications/directory` when it is closed to visitors |
| `/directory/[clientId]` | One listed app, its long description and sources | Public ([DIR-002](../handoff/decisions/DIR-002.md)) | `GET /v1/public/applications/:clientId` |
| `/admin/directory` | Show or hide the app directory for people who are not signed in | Operators; three roles may change it | `/v1/admin/directory` |
| `/admin/changes` | Review the changes owners ask for | Operators; an independent application reviewer decides ([CHG-001](../handoff/decisions/CHG-001.md)) | `/v1/admin/application-changes` |
| `/admin/owner-requests` | Requests for a new owner, one next step each | Operators; two different identity operators approve ([OWN-003](../handoff/decisions/OWN-003.md)) | `/v1/admin/owner-requests` |
| `/admin/ai` | AI health, spending, the switch and monthly limit, and the long descriptions AI wrote | Operators; three roles may change it | `/v1/admin/ai` |
| `/apps/manage/[id]/listing` | An app's descriptions and public listing | App owner | `/v1/applications/:id/listing`, `.../long-description` |
| `/switch` | Open another app quickly; other apps link here | Signed-in; own openable apps ([DEV-007](../handoff/decisions/DEV-007.md)) | `/v1/applications/visible` |
| `/accounts` | Switch to another account used in this browser, or remove one from the list; other apps link here with `client_id` | Anyone; reads this browser's own cookies ([ACC-002](../handoff/decisions/ACC-002.md)) | None to show it; `/v1/session/end` on a switch |
| `/apps/connected/[clientId]/organization` | Choose the one organization an app may see, or create one on the way from the app and go back; the app may add `?type=` | Signed-in; an app the person has used ([ORG-001](../handoff/decisions/ORG-001.md), [ORG-005](../handoff/decisions/ORG-005.md)) | `/v1/account/connections/:clientId/organization`, `POST /v1/organizations` |
| `/apps/open/[clientId]` | Back to the app a switch started from, or why this person cannot enter it | Signed-in | `/v1/entry-requests/{clientId}` |
| `/apps/enter/[clientId]` | Ask an app's managers to be let in, see the question, take it back | Signed-in ([ENT-001](../handoff/decisions/ENT-001.md)) | `/v1/entry-requests/{clientId}`, `/withdraw` |
| `/apps/access` | My app access: questions that still wait, and entry given to this person | Signed-in | `GET /v1/entry-requests`, `GET /v1/account/application-access` |
| `/apps/manage/[id]/connection` | How the app is using AccessLobby, and what AccessLobby can control in it | Current app managers ([DEV-002](../handoff/decisions/DEV-002.md)) | `GET /v1/applications/:id/connection` |
| `/apps/manage/[id]/keys` | Add, require, replace and remove the app's public keys | Current app managers ([DEV-003](../handoff/decisions/DEV-003.md)) | `/v1/applications/:id/keys`, `/key-requirement` |
| `/apps/manage/[id]/change` | Ask for a new address or entry rule for an active app, prove the address, and switch | Current app managers ([CHG-001](../handoff/decisions/CHG-001.md)) | `/v1/applications/:id/change` |
| `/apps/manage/[id]/support` | Set where people get help with the app | Current app managers ([DEV-004](../handoff/decisions/DEV-004.md)) | `/v1/applications/:id/support` |
| `/apps/manage/groups` | Keep the live and test versions of one app together | Signed-in; own managed apps ([DEV-006](../handoff/decisions/DEV-006.md)) | `/v1/application-groups` |
| `/help/app/[clientId]` | Sign-in help and the app's support contact | Public | `GET /v1/app-support/:clientId` |
| `/developers`, `/developers/connect`, `/developers/kits`, `/developers/kits/php`, `/developers/kits/python`, `/developers/services`, `/developers/organizations`, `/developers/moving`, `/developers/outages`, `/developers/api`, `/developers/openapi.json` | Public guide, endpoint and error reference, and the OpenAPI file | Public ([DEV-001](../handoff/decisions/DEV-001.md)) | `apps/web/lib/peer-openapi.json` |
| `/developers/wordpress` | WordPress plugin download, setup steps and fixes; the plugin links on to the request form with its addresses filled in | Public ([WPP-001](../handoff/decisions/WPP-001.md)) | `apps/web/public/downloads/wordpress/latest.json` |
| `/account` | Personal Account Overview | Wave 1, production route | Session + `/v1/me` |
| `/organizations/[id]/structure` and `/structure/[unitId]` | Branches, departments and teams, and the people in one | Members see it, owners and administrators change it and can give an app to everyone in one ([UNIT-001](../handoff/decisions/UNIT-001.md), [UNIT-002](../handoff/decisions/UNIT-002.md)) | `/v1/organizations/{id}/units`, `…/units/{unitId}/app-rules` |
| `/organizations/[id]/new-owner` | An administrator asks to become an owner; others stop it, an earlier owner undoes it | Owners and administrators; asking needs a second sign-in step ([OWN-003](../handoff/decisions/OWN-003.md)) | `/v1/organizations/{id}/owner-request`, `…/owner-request/actions` |
| `/identity` | Identity Profile | Wave 1 | `/v1/me`; future typed profile adapter |
| `/identity/responsibilities` | Organizations, apps and operator roles the person looks after | Signed in, read only | `GET /v1/account/responsibilities` |
| `/recovery` | Recovery & Trusted Contacts | Wave 1 shell; feature-flagged/unavailable until API exists | Future recovery contract |
| `/security` | Security Center | Later | Future session/security APIs |
| `/apps` | Connected Apps | Later | Future app-registry/access contract |
| `/apps/[connectionId]/permissions` | App Permissions | Later | Future consent/permission contract |
| `/launcher` | SSO App Launcher | Provisional/later | Future app registry; ownership review required |
| `/trust` | Trust Score / Trust Level | Provisional/later | Future authoritative assertion provider |
| `/insights` | Insights Overview | Prototype/later | Future authorized telemetry contract |
| `/insights/seo` | SEO / AISEO Performance | Prototype/later | Ownership and data scope unresolved |
| `/insights/reports` | Analytics Explorer / Reports | Prototype/later | Ownership and data scope unresolved |

## `/account` compatibility

`/account` remains the canonical first signed-in destination for the first UI wave. This avoids changing the proven callback and existing staging behavior while the shell is introduced.

The route may become the Personal Account Overview, but it must retain:

- safe server-side session resolution;
- bounded API timeout;
- truthful unavailable state;
- sign-in retry path;
- sign-out action;
- no exposure of raw tokens.

## Layout structure

Recommended route/layout structure:

```text
apps/web/app/
  layout.tsx
  page.tsx
  account/page.tsx
  identity/page.tsx
  recovery/page.tsx
  auth/
  components/
    app-shell/
    navigation/
    feedback/
    ui/
  features/
    identity/
    recovery/
  lib/
    api/
    auth/
    feature-flags/
    fixtures/
```

The exact folders may change during implementation, but feature boundaries and adapter separation must remain clear.

## Responsive behavior

### Desktop

- persistent sidebar;
- top bar with page title context and account controls;
- content width suitable for dense identity information;
- cards and data sections reflow without horizontal page scrolling.

### Mobile

- compact header;
- bottom navigation for the highest-frequency destinations;
- stacked content cards;
- minimum interactive target size of approximately 44 CSS pixels;
- tables convert to lists/cards or controlled horizontal regions with labels preserved.

### Intermediate widths

Tablet behavior must be intentional. Do not rely on desktop shrinking until it becomes mobile.

## Accessibility landmarks

Every authenticated page should expose:

- skip link;
- `header`;
- `nav` with accessible label;
- one `main` landmark;
- hierarchical headings;
- labelled account and theme controls;
- live-region behavior only for meaningful asynchronous status updates.
