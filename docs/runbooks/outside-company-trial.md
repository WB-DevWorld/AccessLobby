# Outside company trial

How AccessLobby tests "Sign in with AccessLobby" for outside companies ([PRV-001](../handoff/decisions/PRV-001.md), [EXT-001](../handoff/decisions/EXT-001.md)). Nothing here opens it to the public.

## 1. Our own test company

Runs on one machine with a disposable database and a loopback Keycloak. No real person's data.

1. `python3 infra/scripts/render-external-live-realm.py <keycloak>/data/import/realm.json`
2. Copy `infra/keycloak/themes/accesslobby` into the Keycloak `themes` folder and start it with a random password in its environment: `EXTERNAL_LIVE_PASSWORD=<random> bin/kc.sh start-dev --import-realm --http-port 18080 --hostname http://127.0.0.1:18080`
3. In `apps/api`: `EXTERNAL_LIVE_ISSUER=http://127.0.0.1:18080/realms/accesslobby-first-party EXTERNAL_LIVE_PASSWORD=<same> TEST_DATABASE_URL=<disposable PostgreSQL> node --import tsx --test test/external-sign-in-live.test.ts`

The test signs one person in to two companies' apps with one password prompt. It fails if anything the companies receive could match the person. It uses real permission records: a checked company, a reviewed request and the person's own answer.

4. For the same journey in a real browser, with the website's permission pages: set `EXTERNAL_LIVE_WEB_PORT` and `EXTERNAL_LIVE_API_PORT` to two free ports before step 1, build the website (`pnpm --filter @accesslobby/web build`), then in `apps/api` run `node --import tsx test/external-journey-browser.mjs` with the settings of step 3. It allows, refuses, comes back, stops and signs out on a phone-sized screen, and saves pictures in `artifacts/external-journey`.

## 2. What the first real company supplies

- Legal name, registration number and country, and proof that it controls its website.
- A link to its privacy notice, and a named privacy contact with an email address.
- Its purpose for sign-in in one sentence, and whether it needs a name or email address, with the reason.
- The exact address people return to after sign-in, the address after sign-out, and an address that receives sign-out messages.
- An AccessLobby organization with two administrators.
- A signed agreement to the outside-company terms, once a lawyer has checked them.
- A technical contact, and 5 to 10 adult testers who agree to take part.

## 3. Gates before a real company takes part

- The lawyer has checked the rules, terms and permission wording.
- "Left before opening" in [EXT-003](../handoff/decisions/EXT-003.md) is done, with evidence, and the service is [installed and checked](outside-sign-in.md).
- The owner has approved this trial, the company and the environment. Opening to other companies is a separate approval.

## 4. What the trial must show

- A person can allow, refuse, stop sharing and sign in again, on a phone and a computer.
- Stopping ends the app's session, and the company deletes the data within 30 days and confirms it.
- The company reports no missing information it truly needs.
