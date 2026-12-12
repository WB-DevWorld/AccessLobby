# AccessLobby legal documents

| File | Status |
| --- | --- |
| [privacy-notice.md](privacy-notice.md) | Draft 0.1, 12 December 2026. Needs legal review and owner details. |
| [terms-of-service.md](terms-of-service.md) | Draft 0.1, 12 December 2026. Needs legal review and owner details. |

Both drafts were written from the source code and design records on main at `5ca40cb`. They describe what AccessLobby stores and does at that revision. Update them whenever data handling changes, for example when account deletion, data export, verification through ZeroTrust Verify or moderation reports are built.

## Before publishing

1. Replace every **[OWNER TO CONFIRM]** placeholder: legal entity name, registered address, contact email, data-protection contact, governing law and jurisdiction, effective date, minimum age, service providers, retention periods, transfer safeguards, the appeal route and the deletion process.
2. Have a lawyer review both documents for each market (including Ghana, Nigeria and the EU, where the servers are).
3. Remove the "DRAFT — NOT YET IN FORCE" box and set the version and effective date.

## Hosting and linking

1. Host the reviewed text on a public HTTPS page, for example on the AccessLobby website or a documentation site.
2. In the operator console, open **Legal links** (`/admin/legal`). An operator with the `application_operator` role enters the page address and, optionally, the link text for each document, plus a change reference. The change is recorded in operator history.
3. Until an address is saved, every link points to the Markdown file in this folder on GitHub.

The links appear in the website footer, on the home page next to sign-in and account creation, on the privacy information page and in the signed-in sidebar. Two stable addresses, `/legal/privacy` and `/legal/terms` on the AccessLobby website, redirect to the current page. Connected apps read the same values from `GET /v1/legal-links` (see the [peer guide](../peers/README.md#14-legal-documents)).

## Sign-in pages (Keycloak theme)

The Keycloak login theme does not show these links yet. Its only overridden template, `register.ftl`, is pinned byte-for-byte to the upstream file by `infra/scripts/test_keycloak_theme.py`, and open PR 165 adds a `template.ftl` override. After that lands, add footer links in `template.ftl` to the stable addresses `/legal/privacy` and `/legal/terms` on the web origin (for example from a theme property set from `WEB_BASE_URL` at build or reconcile time), and extend the theme test. They follow the operator setting, so the theme never needs the configured URL.
