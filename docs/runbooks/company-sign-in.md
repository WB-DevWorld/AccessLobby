# Let a company's staff use their own sign-in

For the AccessLobby operator and the company's identity administrator. The rules are in [SSO-001](../handoff/decisions/SSO-001.md). **Each company needs the owner's approval first**, and production needs the owner's yes for the install. Nothing here is a promise of support or price.

## Set up a company

1. Get the owner's written approval and keep its reference. Check that the company controls each email domain, for example with a DNS record it adds for you.
2. Choose a short name: 2 to 30 lower-case letters, digits or hyphens. It appears in addresses and cannot change later without disconnecting people.
3. The company's administrator registers a web application (OpenID Connect, authorization code) with this redirect address: `<OIDC_ISSUER>/broker/company-<short name>/endpoint`. They send you the issuer, client ID and client secret through a private channel.
   - Microsoft Entra ID: a single-tenant registration. The issuer is `https://login.microsoftonline.com/<tenant ID>/v2.0`. Add the optional claim `email` to the **ID token**, and make sure staff have an email address there.
   - Okta: a web application. The issuer is the company's own Okta address. The `email` claim must be in the ID token.
   - They should require their own second step for this application.
4. In Dokploy set `COMPANY_SIGN_IN_PROVIDERS`, on one line, then deploy:

   ```text
   short-name|Company name|issuer|client ID|client secret|email domains|approval reference
   ```

   Separate domains with commas, and companies with `;`. List subdomains one by one: `acme.example` does not include `staff.acme.example`. A mistake stops the job before it changes anything and names the field, never its value.
5. The job ends with `company_sign_in=1` (the number of companies that are on). If the company's published settings cannot be read, the job says so, leaves that company off and finishes for everyone else.
6. Try it with one test person at `<website>/auth/login?intent=company&company=<short name>`. Then the company puts that address on its staff page.

Not yet tried with a live Entra ID or Okta: the first company is the acceptance test. Menu names come from the providers and can change.

## When it does not work

| The person sees | Meaning | What to do |
| --- | --- | --- |
| The ordinary sign-in page | The company is off, or the short name is wrong | Check the last deploy and the address |
| "Did not send an email address that AccessLobby accepts" | No `email` claim in the ID token, or another domain | The company adds the claim, or the owner approves the domain |
| "You already have an account" | Their address already has an AccessLobby account | They connect it with their own password, or reset that password first |
| "Could not be checked" | The company changed its issuer or keys | Compare the issuer, then deploy again |

## Change or stop

- New client secret: replace it in the setting and deploy. The company keeps the old one until then.
- Stop a company: remove its entry and deploy. Its staff can no longer arrive that way, and accounts stay. Someone without a password sets one with **Forgot your password?**. Sessions already open last until they end.
- In an [account recovery](account-recovery.md), also look at the person's linked companies in the private console. Recovery removes the password, not a company link, so remove a link the person does not recognise before completing it.
- Before going back to a release without this feature, stop every company and delete the `company-*` providers in the [private console](private-iam-console.md). Older releases refuse to deploy while one exists.
