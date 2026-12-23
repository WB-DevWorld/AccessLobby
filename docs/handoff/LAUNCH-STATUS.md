# AccessLobby status for the 26 December 2026 launch

**Updated: 23 December 2026, 10:50 (Accra time, which is UTC).** Refreshed about every 15 minutes until the launch is finished. The other teams' repositories were last read at 10:34.

**The newest version is on the branch `claude/project-thread-2wrvl3`.** The file on `main` is a copy from the day it was merged. Updates stay on the branch because every merge to `main` installs a new release on staging and interrupts sign-in there for more than a minute. To read the newest version:

```sh
git clone --depth 1 --branch claude/project-thread-2wrvl3 https://github.com/WB-DevWorld/AccessLobby
```

or open [this file on GitHub](https://github.com/WB-DevWorld/AccessLobby/blob/claude/project-thread-2wrvl3/docs/handoff/LAUNCH-STATUS.md). AccessLobby's status outside the launch is in [STATUS.md](https://github.com/WB-DevWorld/AccessLobby/blob/main/docs/handoff/STATUS.md).

The launch: a small opening of the Matlao shop to invited members, with 5 to 20 products. Matlao, Medusa and ERPNext do the selling. AccessLobby does the sign-in.

## Readiness

**Not fully ready. Sign-in for the launch works today, and no new AccessLobby production release is needed.** One step on AccessLobby's production is left: finishing Matlao's client secret. Longer sign-ins on Matlao come after it, and people paying by manual Mobile Money need those.

| Check | Result | Seen |
| --- | --- | --- |
| Production website, API and sign-in answer from outside | Passed | [Public check](https://github.com/WB-DevWorld/AccessLobby/actions/workflows/public-uptime.yml), 23 December 10:32 |
| Production sign-in page opens | Passed. A full sign-in is not checked by machine, because no test account is stored | [Sign-in check](https://github.com/WB-DevWorld/AccessLobby/actions/workflows/sign-in-journey.yml), 23 December 07:10 |
| Staging runs main's newest release | Yes, `ea81bb0` | `/health/ready`, 23 December 10:33 |
| Matlao's new sign-in code works with the older AccessLobby on production | Yes, by reading both sources. Not tried signed in | 23 December, Matlao `7f0bdd2` against AccessLobby `94baac1` |

## What AccessLobby owns

Sign-in, sign-up, email verification, password reset, two-step sign-in, the person ID, organizations, and whether a person may enter Matlao. It does not own Matlao's pages, sessions or settings, the shop, payments, delivery or stock. Medusa and ERPNext do not connect to AccessLobby.

## Done

- Matlao is registered and active on production and on staging. Sign-up is open on AccessLobby's production.
- Production runs `94baac1` (installed 14 December). It stays there for the launch.
- The client secret step is written and tested on a local copy. The step itself is pending.
- Matlao's guide has a section on what to do before the 26th. The owner has it and passes it on.
- Matlao's change M-149 was compared with both AccessLobby releases. Production refuses the newer organization contract with `unsupported_memberships_contract`, which is the answer Matlao's fallback expects. The refusal reasons Matlao shows match the ones production sends.
- AccessLobby's own limits were checked in the code for the launch. Sign-in posts are limited for each visitor's address, and API calls for each person, so Matlao's server is not limited as one caller.

## In progress

- Normal AccessLobby development continues on `main` and staging: pull request 312 merged at 10:41, and 313, 315 and 283 are open. None is needed for the launch, and none reaches production.

## Left to do on AccessLobby's side

1. Finish Matlao's client secret on production. **Blocked:** needs the owner's yes, then Matlao's word that the secret is on its server.
2. Pause staging updates during Thursday's joint test. **Planned:** no merges or staging installs on Thursday 24 December from 08:00 to 18:00. The teams have not confirmed the test's time yet, so this can still move.
3. Confirm four of Matlao's eleven staging registration values. **Blocked:** needs someone signed in on staging.
4. One account check on staging. **Blocked:** needs the owner to do it.
5. Watch production sign-in on the 26th.

## What the other teams need from AccessLobby

| Team | Needs | State |
| --- | --- | --- |
| Matlao | The client secret step on production | Prepared, see above |
| Matlao | No staging interruption during the joint test | Planned for Thursday 08:00 to 18:00, time not yet confirmed by the teams |
| Medusa | Nothing | |
| ERPNext, PIM and Bridge | Nothing | |

## What AccessLobby needs from others

| From | What | By |
| --- | --- | --- |
| Owner | Yes or no to the client secret step, and to Matlao's longer sign-ins | Wednesday 23 December |
| Owner or the team running it | Confirm that Thursday's joint test fits between 08:00 and 18:00, or give another time | Wednesday 23 December |
| Matlao | Confirm the client secret is on its production server | Before AccessLobby's step |
| Matlao | After that step, set `ACCESSLOBBY_SESSION_RENEWAL_ENABLED=true` and `SESSION_LIFETIME_SECONDS=2592000` on production. The first alone still ends every sign-in after an hour. Both reach the API through Matlao's own Compose files | Thursday 24 December |
| Matlao | Update production, so the live privacy notice names BPA CETECH GLOBAL LTD and the new sign-in messages appear | Thursday 24 December |
| Matlao | In the practice order, leave a phone asleep on the Mobile Money page, sign in again, and open the order | Thursday 24 December |

## The other teams, as their repositories say

Read from their branches and documents. AccessLobby has not checked their live systems.

| Repository | State | Effect on the launch |
| --- | --- | --- |
| Matlao (`ContentDomains`), `7f0bdd2` | AccessLobby's sign-in contracts merged 10:06 (M-149). Staging runs that version; matlao.com still runs `84a21e7`. Still on branches: delivery choices and Mobile Money (M-151), plan payments through Medusa (M-150), hiding suspended people (M-149, second part) | M-151 must merge and reach production, or customers see neither the new delivery choices nor manual Mobile Money |
| Medusa (`CETECH_Medusa`), `70f6658` | Delivery choices (PR 32) and plan payments (PR 34, off) merged and released to the staging branch. Manual Mobile Money (`momo-manual`) brought up to date with main at 10:30, not merged | Manual Mobile Money waits for that merge and a staging test. Its own notes list production as not launched, with no published products when last checked on 19 December |
| Bridge (`cetech_commerce_bridge`), `677b33f` | 0.21.0 waits for a confirmed payment before it drafts an order | Removes the unpaid-order problem once production has it |
| ERPNext (`CETECH-ERPNext`), `b0cda3d` | Runbook for the production update written 10:22. New image passed staging. Still open there: a rehearsal on a fresh copy of production, practice orders, the stock count | Production products depend on it |
| PIM (`cetech_pim`), `853a668` | 0.28.0 released | Part of the ERPNext update |

## Risks

- **Products on production.** The largest risk to the date, and not AccessLobby's.
- **Mobile Money while signed out.** Until Matlao's longer sign-ins are on, production sign-ins there end after about 15 minutes. The order page must open again after a new sign-in.
- **Little time.** The joint test, the go or no-go at 18:00 on Thursday, and two public holidays are close together.
- **No machine check of a full production sign-in.** A person must try one before opening.

## Launch day, sign-in

1. Before opening: one person signs up, verifies the email, enters Matlao, signs out and signs in again.
2. AccessLobby production is not changed on the day, unless sign-in itself fails and the owner agrees to the fix.
3. If people cannot sign in, note the time and the reference shown on Matlao's sign-in problem page. It is AccessLobby's request ID.

## Recent changes

| Time | What |
| --- | --- |
| 23 Dec 10:50 | Public addresses for sign-in, staging, Matlao and Medusa staging all answered. Pull request 312 merged; staging is still on `ea81bb0` while it is built |
| 23 Dec 10:35 | Matlao's staging runs M-149. Its production already has the AccessLobby account link set, so that request is closed |
| 23 Dec 10:35 | Staging pause planned for Thursday, 08:00 to 18:00 |
| 23 Dec 10:34 | First version. Read all five other repositories. Checked Matlao's M-149 against production and staging |
