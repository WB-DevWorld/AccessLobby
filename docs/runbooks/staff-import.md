# Connect a company's staff directory

For AccessLobby operators and the company's directory administrator. The rules are in [SCIM-001](../handoff/decisions/SCIM-001.md). Nothing here is a promise of support or price.

## Before the first company

1. Invitations by email work on this deployment (the four `MAIL_*` values). Without them, owners must share each invitation link by hand.
2. In Dokploy set `STAFF_IMPORT_ENABLED=true` and `API_PUBLIC_ORIGIN` to the API's public address, without a slash at the end, then deploy. With either one missing, every staff import route answers 404. Production needs the owner's yes.

## For each company

1. Agree it with the company and check that it controls each email domain, for example with a DNS record it adds for you. Never enter a public email service such as `gmail.com`.
2. Operator console, **Organizations**, the organization, **Staff import**: enter the domains and a reference, then **Turn on staff import**. This needs the identity operator role and a fresh second sign-in step.
3. An owner opens the organization, **Staff import**, copies the address and creates a key. The key is shown once.
4. The directory administrator adds a SCIM connection:
   - Microsoft Entra ID: a non-gallery enterprise application, **Provisioning**, automatic. **Tenant URL** is the address, **Secret token** is the key.
   - Okta: a SCIM 2.0 app using header authentication. **Base URL** is the address, the unique identifier is `userName`, and the bearer token is the key. Choose create, update and deactivate users. Leave groups off.
   - The work email address must reach AccessLobby, as `userName` or as the work email.
5. Send one test person first. They get an invitation and accept it. Stop them in the directory and check that the organization no longer lists them.

These menu names come from the providers and can change. No live Entra ID or Okta directory has been connected yet: the first connection is the acceptance test.

## When something is refused

| The directory reports | Meaning | What to do |
| --- | --- | --- |
| 401 | The key ended, expired, or the import is off | An owner creates a new key |
| 400 about the email address | It is not on an approved domain | Correct it, or an operator adds the domain |
| 403 on adding | The key's creator can no longer invite | Another owner creates a key and ends the old one |
| 409 on stopping | The person is an owner | An owner changes their role, then the directory tries again |
| 429 | Too many requests, or 500 invitations today | It continues later by itself |

## Stop it

Ending a key, or **Turn off** in the console, takes effect at once. People who joined stay members until an owner removes them.
