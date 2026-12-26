# AccessLobby legal documents

| File | Status |
| --- | --- |
| [privacy-notice.md](privacy-notice.md) | Draft 0.2, 22 December 2026. Needs legal review and owner details. |
| [terms-of-service.md](terms-of-service.md) | Draft 0.2, 22 December 2026. Needs legal review and owner details. |

Both drafts were written from the source code and design records on main at `5ca40cb`. They describe what AccessLobby stores and does at that revision. Update them whenever data handling changes, for example when account deletion, data export, verification through ZeroTrust Verify or moderation reports are built.

## Before publishing

1. Replace every remaining **[OWNER TO CONFIRM]** placeholder. The owner confirmed on 22 December 2026 that AccessLobby is run by BPA CETECH GLOBAL LTD, No. 1 Adjei Adjetey Street, Ashaley Botwe, Accra, Ghana ([LEG-002](../handoff/decisions/LEG-002.md)), and on 12 December 2026 the contact support@accesslobby.com and minimum age 18. Still open: data-protection contact, governing law and jurisdiction, effective date, service providers, retention periods, transfer safeguards, the appeal route and the deletion process.
2. Have a lawyer review both documents for each market (including Ghana, Nigeria and the EU, where the servers are).
3. Remove the "DRAFT — NOT YET IN FORCE" box and set the version and effective date.

## Hosting and linking

1. The website shows both files at `/legal/privacy` and `/legal/terms` ([LEG-004](../handoff/decisions/LEG-004.md)). After any change here, run `node infra/scripts/sync-legal-text.mjs`; a test fails if you forget. When a file loses its draft box, set its flag in `legalTextIsDraft` (`apps/api/src/legal-links.ts`) to `false`.
2. To use a page somewhere else instead, open **Legal links** (`/admin/legal`) in the operator console. An operator with the `application_operator` role enters the page address and, optionally, the link text for each document, plus a change reference. The change is recorded in operator history.

The links appear in the website footer, on the home page next to sign-in and account creation, on the privacy information page and in the signed-in sidebar. Two stable addresses, `/legal/privacy` and `/legal/terms` on the AccessLobby website, show the text or redirect to the page an operator linked. Connected apps read the same values from `GET /v1/legal-links` (see the [peer guide](../peers/README.md#14-legal-documents)).

## Recording who agreed to which version

Nobody is asked to agree to anything until an operator publishes a version ([LEG-003](../handoff/decisions/LEG-003.md)). Do this only with the reviewed text, after the steps above:

1. Write the version and effective date on the page itself. Save a dated PDF of both pages in the owner's private storage: AccessLobby keeps the address, not the text.
2. In **Legal links**, under **Terms people agree to**, enter the same version, one paragraph on what is new, and a change reference. A version cannot be changed or taken back. The form stays closed while either text is a draft.
3. People see a notice when they open their account and agree at `/identity/terms`. The console shows how many agreed. Nobody is locked out.

For a later version, give people the notice that the terms promise before you publish it: asking starts at once. If the text moves to a new address, save the address first.

## Sign-in pages (Keycloak theme)

**Update, 13 December 2026 (SEC-001).** Every sign-in page now links to `/legal/terms` and `/legal/privacy` on the web origin through a `footer.ftl` override, using the reviewed `appLogoOrigin` property (ADR 030). Sign-up can require "I agree to the Terms of service" with `IAM_TERMS_ACCEPTANCE_REQUIRED=true`, which turns on the engine's registration "Terms and conditions" step; keep it `false` until the reviewed pages are hosted and saved at `/admin/legal`. The engine records the `REGISTER` event, kept 90 days, but no version; the version is recorded separately, as above. The paragraph below is the earlier state.

The Keycloak login theme does not show these links yet. The theme has no reviewed way to learn the web origin: the sign-in pages also serve peer apps, so the client's own address is not the AccessLobby website, and theme-property substitution from the environment has not been qualified in the theme CI. The smallest follow-up is to override the upstream `footer.ftl` macro, which `template.ftl` (added by PR 165) already calls as `<@loginFooter.content/>`. That override would link to `/legal/privacy` and `/legal/terms` on the web origin, with the origin supplied by a reviewed theme property, and would extend `infra/scripts/test_keycloak_theme.py` and the theme workflow's page checks. The stable addresses follow the operator setting, so the theme never needs the configured URL.
