# AccessLobby privacy notice

> **DRAFT — NOT YET IN FORCE. REQUIRES LEGAL REVIEW.**
> This draft was prepared from the AccessLobby source code and design records on 12 December 2026. It has not been reviewed by a lawyer. Every item marked **[OWNER TO CONFIRM]** must be completed before publication. Remove this box when the reviewed version is published.

| | |
| --- | --- |
| Service | AccessLobby (shared sign-in and identity service) |
| Controller (who is responsible for your data) | BPA CETECH GLOBAL LTD |
| Registered address | No. 1 Adjei Adjetey Street, Ashaley Botwe, Accra, Ghana |
| Contact for privacy questions | support@accesslobby.com |
| Data-protection contact or officer | **[OWNER TO CONFIRM: name or role and contact, if one is required or appointed]** |
| Effective date | **[OWNER TO CONFIRM: effective date]** |
| Version | Draft 0.2, 22 December 2026 |

## 1. What AccessLobby is

AccessLobby lets you sign in once and use several independent apps (we call them "connected apps" or "peer apps") with one lasting identity. AccessLobby manages your sign-in, your AccessLobby ID, your organisation memberships and which apps you may enter. **Each connected app is run separately and keeps its own data.** This notice covers only what AccessLobby itself holds. Read each app's own privacy notice for what that app does with your information.

## 2. What we collect and why

### 2.1 Your account and sign-in

| What | Where it is kept | Why |
| --- | --- | --- |
| Email address (also used as your username; older accounts may have a separate one), the name you give, if any, a password (stored only as a secure hash), and any two-step sign-in or passkey settings you add | Our sign-in service (Keycloak), in its own database | To create your account, let you sign in, send account emails (verification and password reset) and protect your account. |
| A lasting AccessLobby ID (a random identifier) and its status (active or suspended) | The AccessLobby identity database | So that you keep the same identity even if your email address changes. Your email address is never used as your ID. |
| A copy of the name on your account, renewed when you visit AccessLobby | The AccessLobby identity database | So that our operators can tell people apart when they help you or review a change, and so that the people who run an app you use see your name instead of a code. |
| The link between your AccessLobby ID and your sign-in account (the issuer and the sign-in service's subject identifier) | The AccessLobby identity database | To connect each sign-in to the right AccessLobby ID. |
| If you save a recovery key: a fingerprint of the key (never the key itself), when you made it, and any request to recover your account. The new email address in a request is kept only as a fingerprint and erased when the request ends | The AccessLobby identity database | To give your account back to you if you lose your email address, and to stop anyone else from taking it. |
| The version of the terms you agreed to, and when | The AccessLobby identity database | To show which terms apply between us. Recorded only once we publish a version and ask you. |
| Sign-in sessions: when you signed in, which app the session was for, and session identifiers | Sign-in service, identity database, and an encrypted cookie in your browser | To keep you signed in, let you see and end your sessions, and sign you out everywhere you choose. |
| Sign-in events (for example successful and failed sign-ins) | Sign-in service | Security and abuse prevention. Kept for 90 days under the current configuration. |
| Your recent session history (sessions you ended and related security events) | Identity database | So you can review your own recent activity. Shown to you for 30 days and removed after that. |

### 2.2 Organisations

If you create or join an organisation in AccessLobby we keep the organisation's name, its self-described type (for example business, nonprofit or cooperative) and optional business category, who declared that type and when, its members and their roles (owner, administrator or member), the name you choose to show to that organisation, invitations, and a history of changes. If an owner or administrator invites someone by email address, we keep that address to send the invitation and match it to the account that accepts it. We remove it 30 days after the invitation is answered, withdrawn or expires. We never tell the inviter whether an address has an account. If an administrator asks to become an owner because the owners cannot be reached, we keep who asked, how they proved it, when, and who decided; the owners and administrators can see the request. If an administrator says that they are leaving, the owners and administrators see that too. An organisation type is described by the organisation itself; AccessLobby does not verify it (see section 6).

### 2.3 Apps and access

We keep the list of registered apps, who owns each registration, its web addresses and domain-ownership proof, whether it is active or suspended, and which people have been granted entry to apps that require a grant (who granted it, when, and when it expires). If you register an app, we keep your registration details and review history. If you manage an app and ask us to email you about new requests for it, we also keep your confirmed email address for those emails. We delete it when you turn them off, no longer manage an app or your account is deleted.

If you own an organisation in AccessLobby, we keep your confirmed email address so that we can remind you when the organisation needs another owner or administrator, and tell you when it is frozen. We also keep when we sent the last reminder for each organisation. We delete the address when you no longer own an organisation or your account is deleted.

### 2.4 Records of administrative actions

When an AccessLobby operator or an organisation or app owner changes something (for example suspends an account, approves an app, changes a membership or updates a setting), we record who did it, what changed, when and a short reference. These history records are append-only: they are not edited or deleted by the service, so that changes can be checked later.

### 2.5 Technical data and logs

Our servers and gateway handle your IP address, browser details and request times so that the service can work, be protected from abuse (for example rate limits) and be diagnosed when something goes wrong. Request limits are counted in memory and are not stored. We also count how fast our pages were: three numbers for a visit, added to a daily total for that page and kept for 56 days. They hold no name, address, cookie or browser details, and we don't count when your browser asks not to be followed. Server logs record request identifiers and outcomes. **[OWNER TO CONFIRM: server and gateway log retention period.]**

### 2.6 Cookies and browser storage

AccessLobby uses only cookies needed to run the service. We do not use advertising or third-party tracking cookies.

| Cookie or storage | Purpose | Lifetime |
| --- | --- | --- |
| `__Host-al-session` | Your encrypted, HttpOnly sign-in session for the AccessLobby website | Until you sign out or the session ends (currently at most one hour for the web session; sign-in may then renew it) |
| `__Host-al-flow` | Short-lived protection for an in-progress sign-in (state and verification values) | Minutes; removed when sign-in completes |
| `__Host-al-asked` | Remembers that you signed out here, or that we already looked for an existing sign-in, so that we do not sign you in again by ourselves | 10 minutes, or 30 days after you sign out |
| `__Host-al-accounts` | Encrypted list of up to five accounts used in this browser (name and email address), so that you can switch between them. You can remove one or all, also when you sign out | 30 days after an account was last used |
| `__Host-al-context` | Remembers whether you are acting personally or for an organisation | Until changed or cleared |
| Sign-in service cookies | Set by our sign-in pages to run the sign-in session and protect forms | Session or as set by the sign-in service |
| Local browser storage | Your display theme and browsing preferences; the installed app caches public pages for offline use | Until you clear it. Private account data is never stored in the offline cache. |

## 3. What connected apps receive

When you sign in to a connected app through AccessLobby, that app receives:

- **Sign-in tokens** (OpenID Connect) that can contain your email address, whether it was verified, your name and username, the sign-in service's identifier for you and a session identifier. The scopes allowed are `openid`, `profile` and `email`.
- **Your AccessLobby ID and status** from our identity API, and whether you may enter that app.
- **Your organisation memberships** (organisation ID, name, your role, and, if the app asks for the newer format, the organisation's self-described type and status), but only if the app calls that API while you are signed in to it.
- **Session status and sign-out signals**, so the app can end its session when you sign out or your account is suspended.

Each app decides what it does with this information and keeps its own account, profile, content and permissions. AccessLobby does not read other apps' databases and apps do not read ours. An app listed as part of the AccessLobby ecosystem is still a separate service with its own terms and privacy notice. **[OWNER TO CONFIRM: whether ecosystem apps are run by the same legal entity and, if so, how they are listed.]**

## 4. Who else processes your data

We do not sell your personal information. We share it only:

- with the connected apps you sign in to, as described in section 3;
- with service providers that host and run AccessLobby for us: EU-hosted servers in Germany, encrypted backups stored with an EU-based storage provider, and an email delivery provider for account emails. **[OWNER TO CONFIRM: final list of service providers and their locations.]**
- with ZeroTrust Verify, which is the verification service for people and organisations across the AccessLobby ecosystem, **only if and when** you or your organisation ask to be verified. This is not in use yet; see section 6;
- when the law requires it, or to protect people, the service or our rights.

## 5. Moderation and suspension

AccessLobby operators can suspend an AccessLobby account, for example for abuse, security reasons or a legal request. A suspended person cannot sign in to AccessLobby or to connected apps through AccessLobby, and connected apps are told that the account is no longer active. Under our platform rules, connected apps hide a suspended person's public content while the suspension lasts. Each app moderates the content and activity inside that app itself and hears appeals about its own decisions; AccessLobby hears appeals about AccessLobby decisions. An operator who already knows your whole email address, for example because you asked for help, can find your account with it. For this we keep a scrambled code made from your confirmed address, not the address; each search is recorded. A connected app's staff may refer a concern to AccessLobby, but only an AccessLobby operator decides on an AccessLobby suspension. Reports, appeals and notices are not yet built as product features. **[OWNER TO CONFIRM: how to appeal today.]**

## 6. Verification

AccessLobby itself does not carry out identity checks, business checks or background checks, and its operators do not verify people or organisations. Verification across the ecosystem is handled by **ZeroTrust Verify**, a separate service. AccessLobby can receive results from ZeroTrust Verify, but this is switched off because ZeroTrust Verify does not run yet. Until it does, every organisation type shown in AccessLobby is self-described. When it is switched on, AccessLobby stores only the outcome (for example "verified"), when it was decided and ZeroTrust Verify's own references, never your documents or evidence. The result about you is shown only to you, is in your data download and is deleted when your account is deleted. Apps can see the result about an organisation's type.

## 7. Where your data is stored

AccessLobby runs on servers in the European Union (Germany). Backups are encrypted and kept with an EU-based storage provider. If you use AccessLobby from outside the EU, for example from Ghana or Nigeria, your information is transferred to and stored in the EU. Connected apps may store data elsewhere under their own notices. **[OWNER TO CONFIRM: the transfer safeguards relied on for transfers from Ghana, Nigeria and other countries, and any registration with a data-protection authority.]**

## 8. How long we keep it

| Data | How long |
| --- | --- |
| Account, AccessLobby ID and sign-in link | While your account exists. You can ask for it to be deleted (see section 9). |
| Sign-in service events | 90 days (current configuration) |
| Your session history shown on your account | 30 days |
| Session receipts given to apps | Until they expire or the session ends (minutes to hours) |
| Which terms you agreed to | Kept with no automatic deletion. **[OWNER TO CONFIRM: retention limit.]** |
| Administrative history (section 2.4) | Kept with no automatic deletion, for accountability and security. A period can be set. **[OWNER TO CONFIRM: retention limit.]** |
| Encrypted backups | Rotated; the current operating standard keeps about 30 days and at least two copies. **[OWNER TO CONFIRM.]** |
| Server and gateway logs | **[OWNER TO CONFIRM]** |

## 9. Your rights and choices

Depending on where you live, you may have the right to ask for access to your data, a copy of it, correction, deletion, restriction or objection, to withdraw consent where we rely on it, and to complain to a data-protection authority (for example the Data Protection Commission in Ghana, the Nigeria Data Protection Commission, or a supervisory authority in the EU). **[OWNER TO CONFIRM: the laws and authorities that apply.]**

What you can do in AccessLobby today:

- see your AccessLobby ID, your organisations, your apps and your recent sessions, and end sessions;
- reset your password from the sign-in page, where password reset is switched on;
- leave an organisation, manage invitations, and change or remove the name an organisation sees;
- download a copy of your AccessLobby data from your identity page. It includes any name you chose to show to an organisation. It also has the name on your account that our operators and the people who run your apps see. Your email address is kept by the sign-in service and is not in that file; ask us for it using the contact above;
- ask for your AccessLobby account to be deleted, from the same page. An operator completes or declines the request within 30 days, and you can cancel it until then. Each connected app keeps its own data, so delete your account inside each app too. After deletion we keep your AccessLobby ID, the request and the administrative history, without your name or email address.

What is **not built yet**:

- **Self-service changes to your name or email address.** Ask us using the contact above.
- **Fine-grained consent controls** for apps.

We will respond within the time the applicable law requires. **[OWNER TO CONFIRM: response time.]** We may need to confirm it is you before acting on a request.

## 10. Legal bases

**[OWNER TO CONFIRM with legal review.]** In draft: we process account, sign-in, session, organisation and app data to provide the service you asked for (contract); we process security events, logs and administrative history for our legitimate interests in keeping the service and its users safe and accountable, and to meet legal obligations; and we rely on consent where the law requires it.

## 11. Security

Passwords are hashed by the sign-in service. Sessions use encrypted, HttpOnly, `__Host-` cookies over HTTPS. Access tokens are short-lived (currently 15 minutes). Operator access is limited to people with an explicit operator role and can require two-step sign-in. Databases for sign-in and for AccessLobby identity are kept separate, and backups are encrypted. No system is completely secure. If a breach affects you, we will tell you and the authorities as the law requires.

## 12. Children

AccessLobby is not intended for children under **18**. If you believe a child has created an account, contact us and we will suspend it and handle the data.

## 13. Changes to this notice

We will update this notice when AccessLobby changes. We will change the version and effective date above, and for significant changes we will tell you on the AccessLobby website or by email before they take effect. The current version is always available from the "Privacy notice" link on AccessLobby pages.

## 14. Contact

BPA CETECH GLOBAL LTD, No. 1 Adjei Adjetey Street, Ashaley Botwe, Accra, Ghana, support@accesslobby.com.
