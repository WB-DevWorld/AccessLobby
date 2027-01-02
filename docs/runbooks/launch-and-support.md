# Launch day and support

**Proposed on 28 December 2026, compared with main on 2 January 2027. Not approved by the owner, not rehearsed.** The plan for opening AccessLobby to the public in January 2027, and for helping people afterwards. No launch day is named yet. This page gives nobody permission to install, announce or contact anyone ([GOV-001](../handoff/DECISIONS_LOG.md#gov-001)).

The steps for each job stay in their own runbooks; this page says when to use them, in what order and who decides. What runs where is in [STATUS.md](../handoff/STATUS.md). Times are for Accra, which is UTC.

## What "launch" means

AccessLobby has been in production since 14 December 2026, first for a pilot. Launch day is therefore not an install. It is the day the owner tells the public that anyone may use it.

**Keep the two apart.** The release goes in at least 7 days earlier. On launch day nothing is installed, so a problem has one possible cause fewer.

## Who does what

One person may hold several roles, except the two marked with a star.

| Role | Does | Who |
| --- | --- | --- |
| Decider | Go or no-go, going back, what the public is told | The owner |
| Stand-in | Decides when the owner cannot be reached | UNKNOWN |
| First line | Reads the support address and answers people | UNKNOWN |
| Identity operator * | Account recovery, deletion, suspension | Needs a named person |
| Second identity operator * | The second approval. Must be a different person, not a second account of the first | UNKNOWN |
| Technical lead | Servers, installs, restore. Needs a way in that works without AccessLobby | UNKNOWN beside the owner |

## Before launch: go or no-go

The decider goes through this list 7 days before, and again the day before. Every row needs its proof, with a date. One "no" in the first two groups moves the launch. A "no" in the third needs a written reason to go on.

### 1. It works

| Must be true | Proof |
| --- | --- |
| The full release has run in production for 7 days | Version read from `/health/live`, the install report, no open fault from it |
| People can sign up, confirm their email, sign in, reset a password and sign out | One recorded walk in production by a person, on a computer and on a phone |
| Every connected app that is live still signs people in | One sign-in and one sign-out in each |
| We know how many people it can serve | A load test with a number. Invite fewer people at once than that number |
| The mail service lets us send enough | Its present sending limit, read in the account. Count two emails for each expected new account. [Our provider's limit](https://forwardemail.net/en/email-api) follows the sender's reputation and grows with use, so a new sender may start low |

### 2. We can repair it

| Must be true | Proof |
| --- | --- |
| A recent off-site backup of both databases can be restored | A dated restore into an isolated copy, with the time it took ([recovery](recovery.md)) |
| Settings and secrets are stored outside the server | The technical lead opens them without AccessLobby |
| Two people can reach the server, the hosting account, DNS and the backups | Each does it once |
| Alerts reach a person who is awake | A test alert, and the minutes until someone answered |
| Every operator has a second sign-in step, and it is required ([steps](privileged-mfa.md)) | A sign-in without it is refused |
| New releases can pass their checks | No accepted security exception ends within the next 14 days ([list](../../infra/security/image-audit-exceptions.json)) |
| The way back below was practised once | Date, minutes and what went wrong |

### 3. We can answer for it

| Must be true | Proof |
| --- | --- |
| The privacy notice and terms are final | A lawyer's text on the site, no draft box ([steps](../legal/README.md#before-publishing)) |
| The lawyer confirmed our data protection duties in each market | A written answer, kept privately |
| The support address works | A message from outside arrives, and the answer arrives back. The address is set at `/admin/legal` and shows on `/help` |
| The first line and both identity operators are named | They have read this page and the [daily guide](accesslobby-operator-daily-guide.md) |
| Recovery was walked through once | Test accounts, from the request to the end ([steps](account-recovery.md)) |
| The public pages promise only what is switched on | Someone reads `/products`, `/business` and `/help` against [STATUS.md](../handoff/STATUS.md) |

## Launch day

Choose a Tuesday or Wednesday morning, so that working days follow. "T" is the moment of the announcement.

| When | Do | Who |
| --- | --- | --- |
| T minus 7 days | First go or no-go. Practise the way back and one pretend outage | Decider, technical lead |
| T minus 3 days | Stop all production installs until T plus 2 days, except to repair an outage or a security fault. Tell the teams of the connected apps the day and hour | Decider |
| T minus 1 day | Second go or no-go. Take a backup by hand and check that it arrived off-site. Prepare the notices below | Technical lead |
| T minus 1 hour | Read the three public addresses, `/health/ready`, `/health/alerts` and the [status page](https://status.accesslobby.com). Free disk and memory. One real sign-in. Nobody else is working on the server | Technical lead |
| T minus 15 minutes | Say "go" or "not today" | Decider |
| T | Announce. Search engines are allowed (`WEB_SEARCH_INDEXING`) only if the owner said yes, and earlier than today, because it needs an install | Decider |
| T plus 15 minutes | A new account from outside: did the email arrive, does sign-in work? | First line |
| Every hour until 20:00 | Alerts, new accounts, failed sign-ins, support address, `/admin` "Waiting for an operator" | First line, technical lead |
| 20:00 | Write down numbers, faults and open messages. Name who receives alerts tonight | Decider |
| T plus 1 to 7 days | The same look every morning and evening | First line |
| T plus 7 days | Review: what people asked most, what to repair, what to change on this page | All |

### When to stop

Stop the launch, without a discussion, when one of these is true:

- Someone sees another person's information, or an account was taken over. [Close the door](#close-the-door) first.
- Nobody can sign in for 10 minutes.
- Confirmation emails do not arrive for 15 minutes.
- `/health/alerts` says `attention` for 30 minutes and the cause is unknown.
- More people write than the first line can answer the same day.

### The way back

Take the smallest step that ends the harm.

1. **Pause the announcement.** Take it down or say "back soon". Nothing technical changes.
2. **Close sign-up for new accounts** at `/admin/registration`. It works within seconds and leaves existing people alone. It needs an owner, administrator or application operator with a second sign-in step, so try the page before launch day. **It also stops new accounts from every connected app**, so tell the shops: their customers can still buy as guests where guest checkout is on. If only one app has the problem, close sign-up for that app instead. If the console is not reachable, set `PUBLIC_REGISTRATION_ENABLED=false` and redeploy, which interrupts sign-in.
3. **Switch off one feature** if it has its own switch.
4. **Put the previous release back**, only if a release caused it ([rollback](go-live-accesslobby-com.md#7-rollback)). Know before each install whether going back needs the databases restored. If it does, decide within one hour: later it loses accounts and passwords changed since the backup, so repair forward. If it does not, nothing is lost, but first do what the release's own pages ask, for example [lift the freezes](second-owner-freeze.md#before-going-back-to-a-release-without-the-rule).
5. **Restore a backup** only when data is damaged. Backups are taken every hour, so up to about an hour of changes is lost ([recovery](recovery.md)).

### Close the door

Only when people's information is at risk. Stop `web` and `iam-gateway`. Nobody can sign in anywhere through AccessLobby or open an account page. The databases and the API keep running, so the evidence stays, and people already inside a connected app stay there. If they must be stopped too, stop `api` as well; apps then refuse them within about 90 seconds. Then follow [incident response](../handoff/OPERATIONS_GUIDE.md#incident-response).

## Support after launch

### Where people ask

| Place | For |
| --- | --- |
| `/recovery` and `/help` | People help themselves first; most cases below end here |
| The support address | Everything about an AccessLobby account |
| The app's own contact, at `/help/app/<client-id>` | Orders, payments, data and permissions inside that app |
| [status.accesslobby.com](https://status.accesslobby.com) | "Is it me or is it down?" |
| GitHub's [private report form](https://github.com/WB-DevWorld/AccessLobby/security/advisories/new) | Weaknesses |

There is no telephone or chat support.

### How fast (proposed)

| Kind | First answer |
| --- | --- |
| Someone else is in my account | At once when read, before everything else |
| I cannot sign in | Launch week: 4 hours, between 08:00 and 20:00. Afterwards: one working day |
| Anything else | Two working days |
| Account deletion | Completed or declined within 30 days |

The first line sees messages, not faults: three people with the same problem within an hour is an [outage](#when-accesslobby-does-not-work), not three cases.

### What to answer

| The person says | Usual cause | Tell them | Who acts |
| --- | --- | --- | --- |
| "I forgot my password" | | Choose "Forgot your password?" on the sign-in page. Each link works once | Nobody |
| "My password is refused, but it is right" | Wrong address, an old username, or too many tries | Use the email address. After many wrong tries, wait 15 minutes ([limits](sign-in-limits.md)) | An operator can end the wait |
| "No confirmation email came" | Spam folder, a typing mistake, or our mail | Look in the spam folder, then start again with the same address. Several people at once: check the mail service | First line; technical lead if several |
| "I lost my phone with the codes" | Lost second step | Sign in with a passkey or a recovery code, then remove the lost app under Security | With neither: identity operator, [only with proof](optional-sign-in-methods.md#lost-second-step-operator-recovery) |
| "I cannot open my old email" | Lost address | Can you still sign in? Then change the address yourself. If not, use your recovery key at `/recovery/request` | Two identity operators, at least 7 days ([steps](account-recovery.md)) |
| The same, without a recovery key | | We cannot give the account back safely. The [exact words](account-recovery.md#never-do-this) | Nobody. No exceptions |
| "The app says I have no access" | The app lets in only people it chose, or takes no new members | Ask the people who run the app | The app's manager |
| "My orders or data are gone" | A second account, or the app's own fault | Compare the account at `/identity`. We never join two accounts for anyone. People can do it themselves at `/accounts/merge` where that is [switched on](account-merge.md); orders and files stay in the app | The person, then the app |
| "My invitation did not arrive" | Without a mail account, invitations are shared as links only | Look in the spam folder, or ask the person who invited you for the link | The organization's administrator |
| "I was asked for my password again" | A new release, or the session ended | This is normal. Check that the address is `accounts.accesslobby.com` | Nobody |
| "My account is suspended" | An operator's decision | We received your message and will look at it again | An identity operator who did not take the decision. The appeal route is UNKNOWN |
| "My organization is frozen" | It has had only one owner for longer than allowed | An owner adds a second owner on the organization's page, and everything works again ([steps](second-owner-freeze.md)) | The organization's owner |
| "My organization is suspended" | An operator's decision | Its owners and administrators usually find the reason on its page. We will look at it again | An identity operator ([steps](operator-console.md#suspend-an-organization-or-lift-the-suspension)) |
| "Our owner is gone" | No owner can be reached | An administrator asks at `/organizations/<id>/new-owner`. It takes at least 30 days | Two identity operators ([steps](company-owner-rescue.md)) |
| "Someone else is in my account" | Takeover | Change your password now and sign out other devices. Do not send us a password or code | Identity operator suspends if the person cannot get in, then [incident response](../handoff/OPERATIONS_GUIDE.md#incident-response) |
| "Delete my account" or "give me my data" | | Do it yourself at `/identity`, under Your data. Each app keeps its own data | Identity operator ([steps](account-deletion.md)) |

### Rules without exceptions

- Never ask for or accept a password, code, recovery key or sign-in link. Tell whoever sent one to replace it.
- Never find or change an account by a name or email address from a message. Use the person's AccessLobby ID or the request in the console.
- Never remove a second step because the story is convincing or urgent. That is how accounts are stolen.
- Never promise what an app will do with its own orders, payments or data.
- Write a case number, the time, what was asked and what was done. Keep personal details in the mailbox, not in GitHub.

**UNKNOWN: what counts as proof for a lost second step.** The runbook asks for an independent channel that we already know. For most people who sign up by themselves there is none. **RECOMMENDED:** until the owner decides, the answer is no, and the pages ask people to save recovery codes when they add a second step.

## When AccessLobby does not work

While it is down, nobody new gets into a connected app. People already inside continue for less than 90 seconds after the last good check, if the app follows our rules. Shops keep selling to guests if they follow the [outage guide](https://app.accesslobby.com/developers/outages). Nothing is deleted.

Installs also interrupt sign-in for a short time. The [holding page](holding-page.md) or a notice says so. Longer than three minutes is an outage.

| Minutes since the first alert | Do | Who |
| --- | --- | --- |
| 0 to 5 | Is it real? Open the three public addresses and the status page. Write down the time. Ask whether someone is installing | Whoever sees the alert |
| 5 to 10 | Call the technical lead, then the decider. From now on one person decides | The same |
| By 15 | Put notice 1 on the [status page](status-page.md#write-a-notice) and tell the app teams | First line |
| 10 to 30 | Find the part with the [table](../handoff/OPERATIONS_GUIDE.md#when-an-alert-arrives). Save the logs before restarting. Right after an install: put the previous release back | Technical lead |
| 30 | Cause unknown? Stop trying things. Choose: restart, previous release or [restore](recovery.md) | Decider |
| Every 60 | Renew the notice, even when nothing is new | First line |
| When it works | One sign-in at AccessLobby and one in each connected app, then notice 2 | Technical lead, first line |
| Within 3 days | Write what happened, what was lost and what changes. Add the [lesson](../handoff/LESSONS_LEARNED.md) | Technical lead |

**The server is lost.** Production is one server today, so sign-in stays away until a new one runs: new server, saved settings and secrets, both databases from the same backup, then DNS. Up to about an hour of changes is lost. How long it takes is UNKNOWN; nobody has timed it. The [three servers](three-server-production.md) are meant to end this risk.

**The status page is also down.** It runs on the monitoring server, so a fault there also stops the alerts. Then write to the app teams directly.

**Personal information may have leaked.** The owner and the lawyer decide at once whom to tell. In Ghana, [Act 843, section 31](https://ghalii.org/akn/gh/act/2012/843/eng@2012-05-18) requires telling the Data Protection Commission and the people concerned as soon as reasonably practicable. Other countries set their own periods, which the lawyer must name before launch.

### Notices

Fill in the brackets. Name no server, person or guess.

1. **Something is wrong.** "[day, time] UTC. Signing in with AccessLobby does not work at the moment. Your account is safe. You can still buy as a guest in shops that offer it. We are working on it and will write here again by [time]." Say "your account is safe" only when you know it.
2. **It works again.** "[day, time] UTC. Signing in works again since [time]. It was interrupted for [minutes] minutes. If you still cannot sign in, write to us from the help page."
3. **Planned work.** "[day] between [time] and [time] UTC we update AccessLobby. Signing in will not work for about [minutes] minutes."
4. **Answer to a person.** "Thank you for writing. We received your message on [day] and will answer by [day]. Please never send us a password, a code or your recovery key."

## What this plan does not know

- The launch day, the stand-in, the first line, the second identity operator and who takes alerts at night.
- How much downtime and data loss the owner accepts. Neither number is recorded.
- How long a full restore or a rebuilt server takes with real data.
- How many people AccessLobby can serve at once in production.
- How long the steps above take. None of the outage steps has been practised as a whole.
