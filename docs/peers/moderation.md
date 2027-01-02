# Moderation in connected apps

This guide covers what every app that signs people in with AccessLobby must do about moderation. It is the peer-facing part of [ADR 024](../adr/024-moderation-boundary.md), a platform contract for AccessLobby and every connected app. Read the [quick start](README.md) first.

| Item | State |
| --- | --- |
| Refusals for suspended people (403 `identity_suspended`, receipt ended) | **On main.** |
| Hiding a suspended person's public content | **Owner decision, 12 December 2026.** Required of every app. |
| Appeals heard by the system that acted; peer staff may refer | **Owner decisions, 12 December 2026.** |
| ZeroTrust Verify verifies people and organisations | **Owner decision, 12 December 2026.** The way results reach AccessLobby is proposed. |
| `organizationStatus` in `accesslobby.memberships.v0.2` | **Pending.** It is being added in PR #158, which is not merged. |
| `accesslobby.standing.v0.1` | **In source** ([STD-001](../handoff/decisions/STD-001.md)). On production only after its next release. |
| `accesslobby.moderation-referral.v0.1`, `accesslobby.verification-result.v0.1` | **Proposed.** These are not built, and the routes do not exist. |

**Who must follow it.** Ecosystem peer apps follow all of it. External apps, once admitted, follow sections 1, 2 and 5. They may refer (section 3) only if an AccessLobby operator enables it for that app.

## The split in one paragraph

AccessLobby decides whether a person or organisation may use AccessLobby, and therefore your app. **You** decide everything inside your app: content, messages, reviews, and whether an account may post, sell, message or follow there. ZeroTrust Verify decides whether claims about people and organisations are true. Nobody writes another system's state, and no status means the same thing in two places.

## 1. Build your own moderation

AccessLobby does not moderate your content and never receives it. Build these in your app, in your own database:

- **Content actions.** Flag, unflag, hide, restore and delete for every kind of user content. Add return to draft where content has drafts. Every action needs a reason code, the acting staff member and the time.
- **App standing for accounts:**
  - warnings
  - feature restrictions with end times (for example posting, commenting, selling, messaging, following, reviewing and reporting)
  - a suspension that applies **in your app only**, with an optional end time
  - the same for organisation accounts in your app
- **Reports from members** about every kind of thing people can see: posts, comments, profiles, accounts, offerings, reviews and organisations. Private messages may be reported only by a participant, and staff may read a message only after it is reported.
- **Report-abuse protection.** Rate limits, one open report per reporter and target, and grouping of many reports about one target into a single item. Never tell anyone who reported them.
- **Reason codes.** Use one list for member reports and staff actions. Include at least these codes:
  - `spam`
  - `scam`
  - `harassment`
  - `hate`
  - `sexual_content`
  - `child_safety`
  - `violence`
  - `impersonation`
  - `privacy`
  - `copyright`
  - `misleading_content`
  - `report_abuse`
  - `ban_evasion`
  - `other` (with a note)
- **Notices and appeals.** Tell the affected account what you did, why and until when. Let them appeal **your** decisions. Someone other than the original decider hears each appeal. Appeals about AccessLobby suspensions go to AccessLobby, not to you.
- **Staff roles.** Grant them in your own app through a private, audited process. An AccessLobby operator role grants nothing in your app, and your staff roles grant nothing in AccessLobby.
- **Audit.** Record every action, appeal and referral.
- **Illegal content.**
  - Remove child-safety material at once.
  - Preserve evidence with restricted access.
  - Tell the owner, and report it as the law requires.
  - Then refer the person (section 3).
  - Never send the material to AccessLobby.

Matlao's design is a worked example: [Matlao's implementation of the platform contract](https://github.com/WB-DevWorld/ContentDomains/blob/docs/moderation-boundary-20261212/docs/MODERATION-BOUNDARY.md).

## 2. React to AccessLobby signals

| What you see | Meaning | What you must do |
| --- | --- | --- |
| 403 `identity_suspended` on `/v1/me` or any bearer route | The person is suspended platform-wide | End every local session for that person, including any session acting for an organisation. Refuse sign-in and show "your account is not active". **Hide their public content and profile** as "account unavailable". |
| 401 `invalid_peer_session` or `active:false` on a receipt check | The session ended. Causes include sign-out elsewhere, suspension, entry revoked or app suspended. | End that local session. Do **not** treat it as a sanction, and hide nothing on this alone. |
| `standing: "suspended"` from `accesslobby.standing.v0.1` | Suspended. It may be lifted, so delete nothing | As for 403: hide content. Ask again later. |
| `standing: "active"` again | Reinstated | Restore only what you hid **because of the signal**. Never lift your own sanctions. |
| `standing: "closed"` | Account closed | Hide permanently, then delete or anonymise under your retention rules. |
| `organizationStatus: "suspended"` in memberships v0.2 | The organisation is suspended platform-wide | End "acting for" sessions for it. Show it as "unavailable". |
| `standing: "suspended"` for an organisation in `accesslobby.standing.v0.1` ([STD-002](../handoff/decisions/STD-002.md)) | The organisation is suspended platform-wide, also while nobody is signed in | Hide its public page as "unavailable" and let nobody act for it. Delete nothing, and show it again when the standing is `active`. |
| `standing: "frozen"` for an organisation | It has no second owner yet ([OWN-006](../handoff/decisions/OWN-006.md)). It broke no rule | Let nobody act for it. Its page may stay, without new activity. Do not call it suspended. All is as before when the standing is `active`. |
| `standing: "not_shared"` for an organisation | Nobody who belongs to it shares it with your app now | Let nobody act for it. Whether its page stays is your rule; delete nothing on this alone. |
| An organisation missing from `/v1/my-organizations` | The membership ended, or (before v0.2) the organisation was suspended | End "acting for" that organisation. |
| 403 `application_entry_denied` | No admission to your app | Show "no access yet". This is not a sanction. |

**Keep signal holds separate.** When you hide content because of AccessLobby standing, record it as a signal hold, not as one of your sanctions. Your staff never edit signal holds. When the standing returns to `active`, remove the signal hold and nothing else. Anything your staff hid stays hidden.

**Ask about people who are not signed in.** Register a service for your app, let your server sign in with its own key, and call `POST /v1/standing` with IDs of people, memberships and organisations you already have, up to 100 at a time ([contract](../integration-contract-v0.1.md)). Every 15 minutes is often enough for most apps. `unknown` means AccessLobby does not tell you about that ID, for example because the person disconnected your app: it is never a reason to delete. Without a service, you learn about a suspension only when the person tries to use your app. Hide their content at that moment.

## 3. Refer a person or organisation to AccessLobby

Refer when the matter concerns the person or organisation **as a whole**:
- fake or impersonating identities
- ban evasion
- account takeover
- fraud across apps
- credible threats
- child safety
- an organisation pretending to be a body it is not

Ordinary content breaches stay with you. Your staff refer, and only an AccessLobby operator decides.

Proposed contract `accesslobby.moderation-referral.v0.1`, route `POST /v1/moderation-referrals` (not built). The full contract is in [ADR 024 section 5](../adr/024-moderation-boundary.md#5-referrals-from-apps-accesslobbymoderation-referralv01).

- **Send** the AccessLobby person or organisation ID, a category, a neutral summary of at most 500 characters, your case reference, and `urgent: true` for `child_safety` and `violent_threat`.
- **Never send** content, media, message text, screenshots, the reporting member's identity, email addresses or phone numbers.
- **Then** poll the referral status. Keep moderating your own content while the referral is open.

| Your reason code | Referral category |
| --- | --- |
| `child_safety` | `child_safety` (urgent) |
| `violence` (credible threat) | `violent_threat` (urgent) |
| `scam`, fraud | `fraud_or_scam` |
| `impersonation` | `impersonation` |
| `ban_evasion` | `ban_evasion` |
| `harassment`, `hate` (sustained, across apps) | `harassment_or_hate` |
| `spam` (fake or bulk accounts) | `spam_or_fake_account` |
| Signs of takeover | `account_compromise` |
| Organisation misrepresentation | `organisation_misrepresentation` |
| `sexual_content` that is exploitative | `sexual_exploitation` |
| Anything else about the whole account | `other` |

## 4. Send verification to ZeroTrust Verify

ZeroTrust Verify verifies people and organisations and runs background checks for the whole ecosystem. AccessLobby does not, and you must not.

- **To verify someone,** send the task to ZeroTrust Verify with the AccessLobby person or organisation ID. ZeroTrust Verify handles consent, evidence and checks. Its intake contract is defined by ZeroTrust Verify, not here.
- **Results for organisations** are proposed to reach AccessLobby through `accesslobby.verification-result.v0.1`, which only ZeroTrust Verify may call. You read the result as `typeStatus` in memberships v0.2 (`self_described`, `pending`, `verified` or `rejected`).
- **Person verification** results are proposed in a future identity contract version and are not built.
- **Self-described values** must be shown as "Self-described". Never show a value as verified unless AccessLobby reports `verified`.
- **Background-check results** never pass through AccessLobby. Obtain them from ZeroTrust Verify under its consent rules, if your app needs them.

## 5. Never do these

- Suspend, close, warn or restrict an AccessLobby person or organisation, or change memberships or roles there.
- Verify a person or organisation yourself, or show anything as verified that AccessLobby does not report as verified.
- Keep a second login, password or credential store, or sign anyone in outside AccessLobby.
- Revoke AccessLobby admission grants as a moderation tool.
- Copy AccessLobby standing into your own sanctions, or treat a 401 as a suspension.
- Send content, private messages, evidence or reporter identities to AccessLobby.
- Read or write AccessLobby's database or another app's database.
- Undo your own sanctions automatically because AccessLobby reinstated someone.
- Leave a suspended person's public content visible once you know of the suspension.

## Reference

- [ADR 024](../adr/024-moderation-boundary.md): the full ownership matrix, contracts, phases and open decisions
- [ADR 023](../adr/023-organisation-types.md): organisation kinds and verification status
- [Error catalogue](errors.md), [OpenAPI description](openapi.json), [quick start](README.md)
