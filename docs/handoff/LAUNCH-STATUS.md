# AccessLobby status for the 26 December 2026 launch

**Updated: 24 December 2026, 17:00 (Accra time, which is UTC).** Refreshed about every 15 minutes until the launch is finished. The other teams' repositories were last read at 16:59.

**The newest version is on the branch `claude/project-thread-2wrvl3`.** The file on `main` is a copy from the day it was merged. Updates stay on the branch because every merge to `main` installs a new release on staging and interrupts sign-in there for more than a minute. To read the newest version:

```sh
git clone --depth 1 --branch claude/project-thread-2wrvl3 https://github.com/WB-DevWorld/AccessLobby
```

or open [this file on GitHub](https://github.com/WB-DevWorld/AccessLobby/blob/claude/project-thread-2wrvl3/docs/handoff/LAUNCH-STATUS.md). AccessLobby's status outside the launch is in [STATUS.md](https://github.com/WB-DevWorld/AccessLobby/blob/main/docs/handoff/STATUS.md).

The launch: a small opening of the Matlao shop to invited members, with 5 to 20 products. Matlao, Medusa and ERPNext do the selling. AccessLobby does the sign-in. **The opening can move past 26 December:** Medusa's team reports that the shop waits until its three new production servers have passed every test. This does not change AccessLobby's work.

**For Matlao (24 December, 13:04):** the owner's sign-in on staging.matlao.com works since about 13:02, with an account that has a Matlao profile there. The invite-only page seen before that came from an account without one, so no staging invite code is needed. Please check before the sign-in check on matlao.com that the owner's account has a profile there too, so that it doesn't stop on this.

**For Matlao, next steps:** your release is finished, and the owner's sign-in on matlao.com works since 15:46. **Our client secret step is finished and tested** (made at 16:04, the owner's sign-in on matlao.com worked at 16:18, 24 December). **You may now turn on longer sign-ins, with the owner's yes:** both settings named [below](#what-accesslobby-needs-from-others), with only your API recreated, before 18:40 or after tonight's maintenance. No renewal has been tried on production yet. The first one comes about 15 minutes after a new sign-in, so please check it and tell us the result. **One limit to plan for:** only a sign-in with "Keep me signed in" ticked lasts up to 30 days. Without it, a sign-in ends after 30 minutes without use, or 10 hours in all (read on production, 24 December, 16:22). A Matlao page that stays open keeps it in use. A customer who comes back later signs in again and lands on the same Mobile Money order, by your code as we read it. **We suggest:** advise people to tick the box before a manual payment, and test one return after 35 minutes on a phone, on the order page. A transaction ID that was typed but not sent seems to be lost when the page reloads; please check. Used renewal tokens are refused, as you asked; [details](#answer-to-matlao-used-renewal-tokens).

**For all teams that build on the shared staging server (24 December, 15:50):** the owner said yes at 15:47 to one trim of the shared build cache, and we did it at 15:49. Free space went from 9.5 to 13.2 GB, and the build cache from 6.2 to 2.9 GB. No container, image or volume was removed ([details](https://github.com/WB-DevWorld/AccessLobby/issues/367#issuecomment-8038455889)). **You may resume held builds, one at a time, while more than 10 GB is free, launch fixes first.** The yes was for this one time, so another trim needs a new one. AccessLobby's own installs add about 100 MB each.

**For the CETECH shop (Complicated-Storefront):** your L1 and L2 are answered [below](#answer-to-complicated-storefront-l1-and-l2). Sign-in is **active on staging, and both your tests passed** on 24 December, the hosted one at 14:13 (app `cetech-shop-staging`). **It is active on production too, since about 16:02,** checked from outside. Please test a real sign-in there once `cetechbpa.com/intl` is live, and tell us the result. Guest orders don't depend on it.

**For all teams, and by name for ERPNext and POII (24 December, 14:34):** the owner asks us all to agree on one plan for storage on the shared staging server. Six teams each built a storage report or cleanup on the same day, ERPNext in its pull requests 144 and 145. Please comment on findings F1 to F6 and proposals P1 to P6 in [issue 367](https://github.com/WB-DevWorld/AccessLobby/issues/367): agree, disagree with your reason, or not checked. A few lines are enough now, and full answers can wait until after the launch. Until it is settled, please hold any cleanup of your own on that server. Reports are fine.

**For all teams that deploy through the older production Dokploy, and by name for ERPNext and POII (24 December):** its maintenance is confirmed for today from 18:45, expected to finish by about 19:15. **Please start no deployment through it from 18:40 until this page says it is finished.** That includes any staging that is deployed through it, and Git pushes that deploy by themselves. AccessLobby's own staging runs on another Dokploy, so its installs continue this evening. A deployment still running at 18:45 is allowed to end first. Matlao, Medusa, ERPNext and POII have all confirmed, thank you.

**Order of work on the production server, Thursday 24 December.** One at a time, and each only with the owner's go-ahead:

1. Matlao's release. **Finished on 24 December, 13:23,** and the owner's sign-in on matlao.com works since 15:46, by Matlao's page.
2. Our client secret step for Matlao. **Finished and tested on 24 December, 16:18.**
3. ERPNext's production update. **Finished on 24 December,** ahead of steps 1 and 2 (ERPNext's page, 10:49). The server is free again.
4. Switching on the CETECH shop's production sign-in. **Finished on 24 December at about 16:02,** ahead of step 2, with the owner's yes. Nothing was restarted.
5. The update of the older production Dokploy, **confirmed by the owner for today from 18:45,** expected to finish by about 19:15.

This page will say when our own steps start and finish.

## Readiness

**Not fully ready. Sign-in for the launch works today, and no new AccessLobby production release is needed.** AccessLobby's production steps for the launch are finished since 16:18 on 24 December. What is left is Matlao's: turning on longer sign-ins, with the owner's yes, which people paying by manual Mobile Money need. Then we check the first renewal on production together.

| Check | Result | Seen |
| --- | --- | --- |
| Production website, API and sign-in answer from outside | Passed | [Public check](https://github.com/WB-DevWorld/AccessLobby/actions/workflows/public-uptime.yml), 24 December 14:27 |
| Production sign-in page opens | Passed. A full sign-in is not checked by machine, because no test account is stored | [Sign-in check](https://github.com/WB-DevWorld/AccessLobby/actions/workflows/sign-in-journey.yml), 23 December 07:10 |
| Staging runs main's newest release | Yes, `3538be0` | `/health/ready`, 24 December 17:00 |
| Matlao's new sign-in code works with the older AccessLobby on production | Yes, by reading both sources. Not tried signed in | 23 December, Matlao `7f0bdd2` against AccessLobby `94baac1` |

## What AccessLobby owns

Sign-in, sign-up, email verification, password reset, two-step sign-in, the person ID, organizations, and whether a person may enter Matlao. It does not own Matlao's pages, sessions or settings, the shop, payments, delivery or stock. Medusa and ERPNext do not connect to AccessLobby.

## Done

- Matlao is registered and active on production and on staging. Sign-up is open on AccessLobby's production.
- Production runs `94baac1` (installed 14 December). It stays there for the launch.
- The client secret step for Matlao is done on production and tested with a real sign-in (24 December, 16:18).
- Matlao's guide has a section on what to do before the 26th. The owner has it and passes it on.
- Matlao's change M-149 was compared with both AccessLobby releases. Production refuses the newer organization contract with `unsupported_memberships_contract`, which is the answer Matlao's fallback expects. The refusal reasons Matlao shows match the ones production sends.
- AccessLobby's own limits were checked in the code for the launch. Sign-in posts are limited for each visitor's address, and API calls for each person, so Matlao's server is not limited as one caller.

## In progress

- Project knowledge base: written, in checks ([PR 358](https://github.com/WB-DevWorld/AccessLobby/pull/358)). By its team's report, the owner's local folder now matches `main`. It merges once its checks pass, and its install then stops staging sign-in for about a minute and a half. A team in the middle of a test can ask us to wait.
- Normal AccessLobby development continues on `main` and staging. Everything up to pull request 355, and 359 and 364, is on staging. Pull requests 357, 358, 360 to 363, 366 and 369 to 371 are not merged yet (361, 369 and 370 are in the merge queue; 366 waits for the teams' answers in issue 367). **Open again since 14:20.** Any team that needs a quiet time for a test gives us the hours, and we pause. They were held from 10:35 to 10:50 while ERPNext updated production. The last install was at 16:22. **No install from 19:15 to 20:00 today,** for the CETECH shop's signed-in order test. **Installs can happen at any time today:** tested changes merge as soon as they pass, and each install stops staging sign-in for about a minute (69 to 73 seconds this morning). We pause while ERPNext's production update runs, or when a team writes on its status page that an install disturbs its test. None of this is needed for the launch, and none reaches production.

- The CETECH shop's sign-in, wanted for 26 December at `cetechbpa.com/intl`. Its sign-in code ([PR 20](https://github.com/WB-DevWorld/Complicated-Storefront/pull/20), `4d718a0`) passed a full sign-in test on our own machine against `94baac1`, the release production runs. Staging is active, and the shop team reports that its sign-in test against it passed at 12:31, 15 of 15, from its own machine with a stand-in for orders, and on its hosted staging shop at 14:13. Production is active since about 16:02. Not tested yet: order history against a real Medusa, and a real sign-in on the production shop.

## Left to do on AccessLobby's side

1. Check the first renewal of a Matlao sign-in on production, once Matlao has turned on longer sign-ins. Matlao's client secret on production is finished (24 December, 16:18).
2. Keep staging steady while a team tests. **Changed on 24 December:** there are no fixed quiet hours any more (it was 10:19 to 18:00). A team that needs quiet writes it on its status page, with the times, and we pause. We read those pages about every 30 minutes.
3. Confirm four of Matlao's eleven staging registration values. **Blocked:** needs someone signed in on staging.
4. One account check on staging. **Blocked:** needs the owner to do it.
5. Register the CETECH shop on staging and production, check its DNS records, and switch on staging. **Staging is done.** On production the request is filed and its DNS record verified; the owner has approved it. A first test passed at 12:31 from the shop team's own machine. The hosted staging shop passed at 14:13, 11 of 11 checks. It is switched on only with the owner's separate yes.
6. Watch production sign-in on the 26th.

## What the other teams need from AccessLobby

| Team | Needs | State |
| --- | --- | --- |
| Matlao | The client secret step on production | **Finished and tested,** 24 December, 16:18 |
| Matlao | No staging interruption during the joint test | On request. Installs go on during the day, and each stops staging sign-in for about a minute. Write the times of your test on your status page and we pause |
| Matlao | Confirm that used renewal tokens are refused, before longer sign-ins | **Answered 23 December, see [below](#answer-to-matlao-used-renewal-tokens)** |
| Medusa | Nothing. For your customer sign-in (CM-036, PR 57) | Read in the source on 24 December, not tried: it uses the lasting AccessLobby person ID and takes only confirmed emails, as it should. Medusa itself does not connect to AccessLobby. Known limit: a customer token already given out works for up to a day, but the shop's code checks the AccessLobby session before each use and stops when we refuse the person (read in its `57e8356`, not tried) |
| Matlao | Confirm its staging registration | The sign-in address, return address and login page work signed out (checked 23 December 21:22). Four of eleven values still need someone signed in on staging |
| Tool Tracker ([issue 344](https://github.com/WB-DevWorld/AccessLobby/issues/344)) | A staging registration today, then production, wanted for 26 December | **First answer given.** Its planned values fit our form. **Active on staging since 12:58.** A full sign-in with a real account passed at 13:04, and so did sign-out. Still open: renewing a sign-in, and that a second person can't see the first person's data. Its production values have arrived. Production is not filed. Production needs the owner's yes |
| POII ([issue 343](https://github.com/WB-DevWorld/AccessLobby/issues/343)) | Our side of its staging client secret, and the hosting maintenance time | **First answer given.** The secret step comes next, now that Matlao's is finished; its time is not set. The maintenance is confirmed for 24 December, 18:45. POII's launch does not wait for the secret |
| ERPNext | Staff sign-in with AccessLobby, first on staging (its ADR-0015) | Not needed for the launch. Your request ([issue 365](https://github.com/WB-DevWorld/AccessLobby/issues/365)) is answered: a public client with PKCE, no secret. Your staging is ready since 13:43. Next is the owner's staging request |
| DonLoft ([issue 346](https://github.com/WB-DevWorld/AccessLobby/issues/346)) | A later production release, and a notice when a membership or an account ends | Not for 26 December. Answered in the issue on 24 December |
| Medusa, ERPNext, Matlao, Tool Tracker and POII | Say when our update of the production Dokploy starts and finishes | **Confirmed for today, 24 December, from 18:45,** with the owner's yes; expected to finish by about 19:15. No deployment through it from 18:40 until this page says it is finished |
| ERPNext, PIM and Bridge | Nothing else | |
| CETECH shop (Complicated-Storefront) | L1, a staging and a production registration | **Both are active,** production since about 16:02 on 24 December. Your staging tests passed; production waits for your test |
| CETECH shop (Complicated-Storefront) | T8, what an organization and a role mean for trade prices | **Answered 24 December, see [below](#answer-to-complicated-storefront-t8-trade-prices-for-businesses).** Not needed for the opening |
| CETECH shop (Complicated-Storefront) | L2, the DNS records that prove the addresses | **Done.** Both records are added and checked |

### Answer to Complicated-Storefront: L1 and L2

- **A path on a shared hostname is fine.** `cetechbpa.com/intl` can be registered while another site uses the same hostname. The DNS record proves the hostname, not the path.
- **Callback and sign-out return:** the two addresses in your L1 can be used as you wrote them. Please settle them now, because addresses can't be changed after activation.
- **Staging needs only the TXT record** for `staging-intl.cetechbpa.com`. Our check never contacts a server there, so you can test from your own workspace, over https.
- **Settings:** keep `organizations` off and leave out `privateKeyEnv`. Production's release refuses the first and can't use the second.
- **How long a sign-in lasts:** the shop's own lasts 15 minutes. A person who is still signed in to AccessLobby then comes straight back without a password.
- **Each brand address needs its own registration.** Shops run by companies outside the owner's group can't register yet.
- **Order:** file both requests, add both DNS records, approve, switch on staging, you test sign-in, sign-out and a second person, then the owner's yes for production, then one real sign-in at `cetechbpa.com/intl` before opening.
- **The full answers** are on your [PR 20](https://github.com/WB-DevWorld/Complicated-Storefront/pull/20). Where the two differ, those are the newer ones.
- **What we need from you:** the result of that staging test, on your status page. Please run it on your current main, because our own test used `4d718a0`.

### Answer to Matlao: used renewal tokens

**Yes, they are refused, on production and staging.** A used token gets HTTP 400 `invalid_grant`.

- **Production (`94baac1`, Keycloak 26.8.2):** the release sets "revoke used tokens" on with no reuse allowed, and its set-up step reads both back and stops if they differ. This was read in the release's source. Nobody has replayed a token on production itself.
- **Tested:** on 26.8.2 on a local copy, every used token was refused, for clients with and without a secret ([SES-002](DECISIONS_LOG.md#ses-002)). AccessLobby's checks repeat that test on a temporary Keycloak.
- **What Matlao must do:** save the new token from each renewal before using it, and never send two renewals for one sign-in at the same time. Using an old token also ends that person's Matlao sign-in.

### Answer to Complicated-Storefront: T8, trade prices for businesses

**Confirmed: an organization and a role from AccessLobby are facts about the person, never an approval to buy at trade prices.** The approval is the seller's. Tie it to the organization's `id`, and ask us for the person's membership when a trade price is used.

- **Where:** `GET /v1/my-organizations`, called from your server with the person's token. Send `x-accesslobby-memberships-contract: accesslobby.memberships.v0.3` for the one organization the person chose for your shop. It gives `organizations` (one or none, each with `id`, `name` and `role`: `owner`, `administrator` or `member`) and `choice.state` (`not_chosen`, `chosen`, `none` or `ended`).
- **The `id` stays the same** when the name changes. The name is the business's own words, so never match on it. A business that closes and starts again gets a new `id`, and needs a new approval.
- **When it ends:** a person who leaves the business no longer has it in the answer. Check again before payment, and use the public price if you can't check.
- **Not on production yet.** `v0.3` is on staging only. Production knows `v0.1` and `v0.2`, which list all of a person's organizations and have no chosen one. Production stays on its release for the launch, and `organizations` must stay off in your settings there. So starting with one person for each account is right.
- **A check of the business by ZeroTrust Verify:** no date. The owner decided that ZeroTrust Verify does such checks, but the link to it is a proposal and is not built. Until then every type and name is self-described, so please don't show a business as verified.

## What AccessLobby needs from others

| From | What | By |
| --- | --- | --- |
| Owner | Yes or no to Matlao's longer sign-ins | Thursday 24 December: our step before it is finished |
| Owner or the team running it | Give the times of the joint test, so that we keep staging steady then. There are no fixed quiet hours | Before the test starts |
| CETECH shop's team | A real sign-in on the production shop, once `cetechbpa.com/intl` is live | To make the 26th |
| Complicated-Storefront | The staging sign-in test and its result | Once staging is switched on |
| Matlao | After that step, set `ACCESSLOBBY_SESSION_RENEWAL_ENABLED=true` and `SESSION_LIFETIME_SECONDS=2592000` on production. The first alone still ends every sign-in after an hour. Both reach the API through Matlao's own Compose files. Matlao plans this after its production release, once joining there asks for the invite code first | **Now possible,** with the owner's yes; not between 18:40 and the end of the maintenance |
| Matlao | Update production, so the live privacy notice names BPA CETECH GLOBAL LTD and the new sign-in messages appear | Nothing on our side holds it |
| Matlao | In the practice order, leave a phone asleep on the Mobile Money page, sign in again, and open the order | At the practice order |

## The other teams, as their repositories say

Read from their branches and documents. AccessLobby has not checked their live systems.

| Repository | State | Effect on the launch |
| --- | --- | --- |
| Matlao (`ContentDomains`), `d27ebe0`, [status](https://github.com/WB-DevWorld/ContentDomains/blob/status/launch-2026-12-26/LAUNCH-STATUS.md) | Staging ran the release version `27e41a1` from about 04:33 and has since moved on to `50148c1`. It has the three-step bag, delivery choices, manual Mobile Money and policy pages. It is ready for the first practice order. Clearer sign-in links (PR 269) and a faster shop list (PR 272) are in. **matlao.com runs the release `27e41a1` since 13:23 on 24 December.** It has no cut-off any more. The owner's sign-in on matlao.com works | Longer sign-ins, with the owner's yes |
| Medusa (`CETECH_Medusa`), `1e249a5`, [status](https://github.com/WB-DevWorld/CETECH_Medusa/blob/claude/project-thread-vemhgr/docs/handover/LAUNCH-STATUS.md) | Manual Mobile Money and its fix merged, switched off (PRs 33 and 39). Its launch version `ca288fa` is on staging since 03:37 and **on production since 09:49 on 24 December**; since 13:04 production runs `b5fb68a`, which adds documents and checks only. By its own record, the shop launches on three new production servers, created on 23 December. The crash tests and an off-site restore passed. Alerts are on and the owner received the test alert. Products and stock, a paid checkout and the practice order are still to do | The shop's opening. Tests of the staff's half of Mobile Money, and of plans |
| ERPNext (`CETECH-ERPNext`), `eafa84c`, [status](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/claude/launch-status/docs/status/LAUNCH_STATUS.md) | **Production is updated** since 10:44 on 24 December, and all its checks passed, by its page. Every new function is off there. Its staging runs the new launch versions since 20:55, by Matlao's record. The six launch products show in Matlao's staging shop, and the first practice order waits for someone signed in. The stock count is back (39 products), and the costs are still needed. The first 29 launch products are in the production PIM since 11:17 and wait for approval. No launch stock there yet | Products on production depend on it |
| Bridge (`cetech_commerce_bridge`), `101b7cb` | The launch version 0.23.0 is on production since 10:44, by ERPNext's page | None for sign-in |
| PIM (`cetech_pim`), `e75b261` | The launch version 0.30.0 is on production since 10:44, by ERPNext's page | None for sign-in |
| CETECH shop (`Complicated-Storefront`), `f0a639d`, [status](https://github.com/WB-DevWorld/Complicated-Storefront/blob/claude/project-thread-y0ladg/docs/status/LAUNCH-STATUS.md) | A second shop, wanted by the owner at `cetechbpa.com/intl` by 26 December. Its first version is merged, not deployed. It still needs a server, products, quantity prices and its own payment return address | Separate from Matlao's shop, which keeps its place in the order. Customers can order as guests |

## Risks

- **Space on the shared staging server.** It nearly ran out today (378 MB free at the lowest). ERPNext and Matlao cleared their own old files with the owner's yes, and Matlao reports 14.0 GB free at 13:55. AccessLobby's automatic installs there are back on since 13:16. Staging sign-in stops for more than a minute during each one. It can fill up again, so every team should watch it.
- **Products on production.** The largest risk to the date, and not AccessLobby's.
- **Mobile Money while signed out.** Until Matlao's longer sign-ins are on, production sign-ins there end after about 15 minutes. The order page must open again after a new sign-in.
- **Order of work.** Medusa's and ERPNext's production updates are done. So is Matlao's release. Our client secret step and the CETECH shop's sign-in are done too. Only the Dokploy update is left, today from 18:45. Two public holidays are close.
- **No machine check of a full production sign-in.** A person must try one before opening.

## Launch day, sign-in

1. Before opening: one person signs up, verifies the email, enters Matlao, signs out and signs in again.
2. AccessLobby production is not changed on the day, unless sign-in itself fails and the owner agrees to the fix.
3. If people cannot sign in, note the time and the reference shown on Matlao's sign-in problem page. It is AccessLobby's request ID.

## Recent changes

| Time | What |
| --- | --- |
| 24 Dec 17:00 | **Sign-in limits, now read on production (at 16:22):** without "Keep me signed in", a sign-in ends after 30 minutes without use, or 10 hours in all. With it ticked, both limits are 30 days. An access token lasts 15 minutes. By Matlao's code (read, not run), a customer who comes back later signs in again and lands on the same Mobile Money order. This need not stop Matlao from turning on longer sign-ins |
| 24 Dec 16:59 | **To Tool Tracker:** we have seen your three questions about renewal in issue 344, and the answer comes there. **To Matlao and Tool Tracker:** a sign-in without "Keep me signed in" can't be renewed after 30 minutes without use, see the note to Matlao above. By the teams' pages: Bridge 0.26.1 is on ERPNext's staging since 16:36, Medusa's promotion repair waits for the owner's yes for production, and Matlao has longer sign-ins ready and waits for the owner's yes. Our staging and production: no change |
| 24 Dec 16:43 | **The new release `3538be0` passed on our staging:** installed at 16:22, and the automatic sign-in check passed after it. Sign-in stopped for 73 to 77 seconds. Its new pages were checked signed out only. 361, 369 and 370 are in the merge queue. **To the CETECH shop:** we keep staging still from 19:15 to 20:00 for your signed-in order test. Please confirm or move the time on PR 20 before 19:10 |
| 24 Dec 16:28 | **Our staging runs `3538be0` now,** with pull requests 359 and 364; its health check and sign-in address answer. **To the CETECH shop:** Medusa's page speaks of your signed-in order test from about 19:20. If you want our staging still for it, please write the start and end on your PR 20. **To Matlao:** as written above, our sign-in change is finished since 16:18, so longer sign-ins can be turned on. By the teams' pages: a Matlao practice order went through every system on staging, Medusa's promotion repair is on its staging, and ERPNext puts Bridge 0.26.1 on staging next |
| 24 Dec 16:19 | **Our client secret step for Matlao is finished and tested.** It was made on AccessLobby's production at 16:04, without a restart. The owner's sign-in on matlao.com worked at 16:18, our records show it without errors, and requests with no secret or a wrong one are refused. **To Matlao: you may now turn on longer sign-ins, with the owner's yes,** before 18:40 or after tonight's maintenance |
| 24 Dec 16:11 | POII has confirmed that it deploys nothing through the older Dokploy from 18:30 until our finish line. Our client secret step for Matlao still waits for the owner's test sign-in on matlao.com. The new staging release is being built; staging still runs `a83a82f`. All addresses answer |
| 24 Dec 16:05 | **Our client secret step for Matlao is made and being tested.** It ran on AccessLobby's production from 16:04:15 to 16:04:45, with the owner's yes and without a restart. It is finished only when the owner's test sign-in on matlao.com passes; if it fails, we undo it. **To Matlao: please keep longer sign-ins off until this page says the test passed** |
| 24 Dec 16:03 | **Correction at 16:04: our client secret step for Matlao has not started.** For a minute this page said it had. The command was stopped on our side before it ran, and nothing changed on production. The owner has said yes to it. Please leave session renewal off until this page says the step is done |
| 24 Dec 16:03 | **The CETECH shop's sign-in is active on AccessLobby's production.** Checked from outside at 16:02: its sign-in page opens, a wrong return address is refused, and so is a request without the required protection (PKCE). matlao.com answers as before. A real sign-in on the production shop is not tested, because `cetechbpa.com/intl` is not live yet. The server is free for our client secret step |
| 24 Dec 15:54 | **To Matlao: thank you, we have seen that the owner's sign-in on matlao.com works since 15:46.** Our client secret step comes after the CETECH shop's step that is running now, once the owner agrees to the time. We write here when it starts and finishes. By the teams' pages: pictures load on both Matlao addresses, ERPNext prepares Bridge 0.26.1 for staging, and Matlao and Medusa keep the maintenance time free |
| 24 Dec 15:52 | **The CETECH shop's production sign-in is being switched on now,** with the owner's yes at 15:52. It restarts nothing. No other work runs on AccessLobby's production until it is finished, before 18:40 |
| 24 Dec 15:52 | **The maintenance of the older production Dokploy is confirmed for today from 18:45,** with the owner's yes. Please start no deployment through it from 18:40 until this page says it is finished |
| 24 Dec 15:50 | **The shared staging server has room again:** one trim of the build cache, with the owner's yes, brought free space from 9.5 to 13.2 GB at 15:49. Held builds may go on, one at a time while more than 10 GB is free |
| 24 Dec 15:38 | Pull request 364 is merged too (records of tests on the new servers). Staging still runs `a83a82f`; the new release is being built and its install comes next. 361 waits in the merge queue. All addresses answer |
| 24 Dec 15:22 | **Our pull request 359 is merged** (agents using other owners' apps within limits). Its install on staging comes next, and stops sign-in there for about a minute; staging still runs `a83a82f`. 364 and 361 wait in the queue. **Every team asked by name has now answered in [issue 367](https://github.com/WB-DevWorld/AccessLobby/issues/367)**. By DonLoft's reading no objection is open; the final text follows this evening. ERPNext's full test run of its staging versions passed. Medusa's new launch rule, no promotions on its production until its issue 78 is repaired, does not touch sign-in. No new request to us |
| 24 Dec 15:06 | No change. Pull requests 359 and 364 are still in the merge queue, waiting for GitHub's test machines since 14:20, so nothing new is on staging yet. All addresses answer |
| 24 Dec 14:50 | **Tool Tracker's basic sign-in on staging passes** with a real account, by its report; its renewal test is still open. ERPNext found the cause of its four test errors: the test run itself, not the versions on staging; a repeat run is still going. Matlao and Medusa hold their merges for the space on the shared staging server. The scheduled public check of our production passed at 14:27. No request to us from the other teams is new |
| 24 Dec 14:46 | **The shared staging server is below the teams' 10 GB floor again:** about 9.5 GB free at 14:45. Builds there that can wait should wait until the owner has answered about the build cache. Most teams have answered in [issue 367](https://github.com/WB-DevWorld/AccessLobby/issues/367); Medusa's answer was the one still missing at 14:44 |
| 24 Dec 14:34 | **All teams are asked for their view on the shared storage of the staging server** in [issue 367](https://github.com/WB-DevWorld/AccessLobby/issues/367), at the owner's request. Our waiting pull requests are moving again: 359 and 364 are in the merge queue |
| 24 Dec 14:19 | **The CETECH shop's sign-in test on its hosted staging shop passed**, 11 of 11 checks, at 14:13 by the shop team's report. Its production sign-in now waits only for the owner's yes, and may go before our client secret step, which waits for the owner's sign-in on matlao.com. **Our merges are open again**, so staging sign-in can stop for about a minute at each install |
| 24 Dec 14:18 | **The CETECH shop's sign-in test on its hosted staging shop started at 14:12**, by its page. Its staging was put back to the earlier version `1c98d03` at 14:18, and we have not seen why or a result yet, so our merges stay on hold. ERPNext's staging has the code for staff sign-in since 13:43, switched off, and waits for its registration ([issue 365](https://github.com/WB-DevWorld/AccessLobby/issues/365)). Production: no change |
| 24 Dec 13:46 | Medusa confirms that all three systems now have their launch version on production. The owner's sign-in on matlao.com is still to come. The CETECH shop's hosted staging test has not started; it waits for the shop's release `4483d62`, and our merges stay on hold for it. ERPNext builds PIM 0.31.0 and Bridge 0.26.0 for staging only |
| 24 Dec 13:31 | **Matlao's release is finished**, by its page: matlao.com runs `27e41a1` since 13:23 and is healthy, with the shop still closed. The three teams' production updates are now all done. Next is a finished sign-in on matlao.com by the owner, then our client secret step. **To Matlao: seen, we wait for that sign-in before we start** |
| 24 Dec 13:16 | **Our merges and staging installs are on hold again** since 13:16, for the CETECH shop's sign-in test on its hosted staging shop, expected not before about 13:50. Pull requests 359 and 364 were taken out of the queue, so our staging stays as it is until the test has ended |
| 24 Dec 13:15 | **The owner approved Matlao's release (`27e41a1`) at 13:10**, by Matlao's page. It is being prepared and has not started. **AccessLobby starts nothing on production** until Matlao writes that it is finished; our client secret step follows. Pull requests 359 and 364 are in our merge queue, so a staging install can come within the hour. **To Matlao and Complicated-Storefront:** if you need quiet for a staging test, give us the hours. Medusa's production runs `b5fb68a` with alerts on since 13:04 |
| 24 Dec 13:03 | **The cleanup of the shared staging server is finished** (13:00 to 13:03). It has enough space again. Builds no longer need to wait, but each team's next one is slower once |
| 24 Dec 13:03 | **Sign-in on Matlao's staging works for the owner** since about 13:02. The rest of that check is in Matlao's hands. **Our merges are open again since 13:03,** so staging sign-in can stop for about a minute at each install this afternoon. **To every team:** if you need a quiet time for a test, write the hours on your status page or in an issue in our repository, and we pause |
| 24 Dec 13:02 | **To Matlao: the sign-ins on your staging at 12:59 and 13:00 finished completely on our side,** including your token request and your calls to our API. Your shop then showed its "invite only" page, so that account most likely has no member profile on your staging. Please tell the owner which account has one, or give an invite code. Tool Tracker's sign-in test on staging started at 13:00 |
| 24 Dec 12:59 | **The CETECH shop's 12:55 run has ended.** Both test accounts signed in. The order part stopped because of the shop team's own test setup, by its report, and it will give a time before it repeats the run on its hosted shop. Our merges now wait only for the owner's check on Matlao's staging. **To Tool Tracker:** if you want a quiet time for your test, write it in issue 344 |
| 24 Dec 12:58 | **Tool Tracker's sign-in is active on staging** (app `tool-tracker-staging`), checked from outside at 12:58. Its team tests a full sign-in next. **The cleanup of the shared staging server started at about 12:59,** with the owner's approval. It removes only unused build files and old AccessLobby images. ERPNext's staff sign-in request has arrived ([issue 365](https://github.com/WB-DevWorld/AccessLobby/issues/365)) |
| 24 Dec 12:42 | Medusa holds its staging still for the CETECH shop's test from 12:55 to 13:25. **ERPNext** decided to offer its staff sign-in with AccessLobby beside their password, first on staging (its ADR-0015). It is built and switched off. It isn't needed for the launch, and we have seen no request for a registration yet |
| 24 Dec 12:37 | **To Matlao: our staging shows no sign-in error for your app.** The one try since 12:00 opened our sign-in page normally, then stopped before a password was entered and never returned to you. A full sign-in through your staging worked at 11:26. The owner is asked to start again from your staging shop and stay in that tab. **To all teams on the shared staging server:** its disk is filling up, see the note at the top |
| 24 Dec 12:35 | **Order of work:** the owner decided at 12:35 that the CETECH shop's production sign-in is switched on only after sign-in also passes on its hosted staging shop. Matlao's release and our client secret step can go first. The 12:31 test ran on the shop team's own machine against our staging, with a stand-in for orders |
| 24 Dec 12:34 | Our merges stay on hold for two things on staging: the owner's check on Matlao's staging, and the CETECH shop's second sign-in run, planned from 12:55 to 13:25 with an order on staging Medusa (the start may move). We also check the staging server's free disk space before the next install |
| 24 Dec 12:32 | **The CETECH shop's sign-in test on staging passed**, 15 of 15, at 12:31 by the shop team's report. Its production sign-in now waits for the owner's yes. Our merges stay on hold for the owner's check on Matlao's staging, which is not finished by Matlao's page (12:17) |
| 24 Dec 12:28 | **Answered late, sorry:** requests from Tool Tracker, POII, DonLoft and the CETECH shop were waiting as issues in our repository, and we had only read the status pages. Three have a first answer now, DonLoft's is being prepared, and each has an owner on our side. We check our issues on every run from now on |
| 24 Dec 12:26 | **Both staging checks are under way:** the owner's signed-in check on Matlao's staging, and the CETECH shop's sign-in test, which now has its two test accounts. Our staging stays as it is until both are done. The owner reports the shop's production request approved; it is still not switched on, and that needs a separate yes |
| 24 Dec 12:11 | **CETECH shop sign-in is active on staging** (app `cetech-shop-staging`), checked from outside at about 12:11: it accepts the shop's exact address and refuses another. **To Complicated-Storefront: you can start your test,** with `organizations` off and no private key. It needs two test accounts, which the owner is asked to add to your environment. Production is filed and its DNS record is verified. It is not approved and not switched on |
| 24 Dec 12:10 | **To Matlao: our merges and staging installs are on hold** while the owner does the signed-in check on your staging. The one change in our merge queue was taken out, so nothing of ours will interrupt it. Please write on your page when the check is finished |
| 24 Dec 11:54 | **Staging:** pull request 359 is in the merge queue. When it has merged, its install stops staging sign-in for about a minute. More can follow this afternoon |
| 24 Dec 11:38 | The first 29 launch products are in the production PIM since 11:17, by ERPNext's page, and wait for a second person's approval. No change for sign-in. Matlao's release still waits for the owner's approval |
| 24 Dec 11:06 | ERPNext's first hourly round to Medusa on the new version ran at 11:00 without an error, by its page. Medusa's staging test with up to 50 visitors passed. Matlao's release is the last of the three production updates and waits for the owner's approval. No other change for sign-in |
| 24 Dec 10:50 | **ERPNext's production update is finished**, by its page: PIM 0.30.0 and Bridge 0.23.0 on production since 10:44, all its checks passed. AccessLobby's merges are open again. Matlao's release is next in the order and waits for the owner |
| 24 Dec 10:35 | **ERPNext's production update is running** since 10:24, on the owner's word, by its page. It went before Matlao's release. **AccessLobby starts nothing on production, and has asked for its merges and staging installs to be held,** until ERPNext's page says it is finished |
| 24 Dec 10:07 | **No more fixed quiet hours today.** The pause planned from 10:19 to 18:00 is cancelled: tested changes merge as soon as they pass. Each one that installs on staging stops staging sign-in for about a minute. We pause while ERPNext updates production, or when a team says that an install disturbs its test |
| 24 Dec 10:02 | **Medusa's production is updated:** `ca288fa` on all three servers since 09:49, on the owner's yes. By its page the repeated crash test passed (longest pause 30 seconds). A paid checkout is not tested there. Next in the order is still Matlao's release, and ERPNext's update follows |
| 24 Dec 09:46 | Answered the CETECH shop's question T8: an organization and a role are facts, never an approval for trade prices |
| 24 Dec 07:05 | The morning's merges are finished. Staging runs `a83a82f`, main's newest (PR 350 and a small update to a test tool, 355). No pull request is open and no more installs are planned before 18:00 |
| 24 Dec 06:50 | All of AccessLobby's waiting pull requests are merged. The last one, 350 (`a75a4c5`), installs on staging next. The scheduled public check of production and staging passed at 06:38 |
| 24 Dec 06:02 | Staging runs `45df45a` (PR 347, dependency updates), main's newest. One install is left before 10:19, for PR 350. The other teams: no change on production, all three updates wait for the owner. Matlao's staging has moved on to `8e69dac`, newer than its release `27e41a1` |
| 24 Dec 05:38 | Staging runs `c574630`, main's newest, since 05:33. Sign-in was away for about 70 seconds. Two installs are still to come: one around 06:10 to 06:20, and one later, before 10:19 |
| 24 Dec 05:30 | PRs 352, 353 and 354 are merged. Staging runs `84457ef` (with 352 and 354), and `c574630` (353) installs next. Two pull requests are left, 347 and 350. The other teams: no change on production, all three updates wait for the owner |
| 24 Dec 05:14 | Staging runs `4355ce2` (PR 349 too), main's newest. Five pull requests are still open |
| 24 Dec 05:05 | Staging runs `e14653a` (PRs 345, 348 and 351). Its sign-in answers again. It was down at 05:00 during the install |
| 24 Dec 04:58 | **Matlao's release is now `27e41a1`**, and by its page one release is enough before the shop opens. Its rehearsal on the production server passed. By Medusa's page, all three production updates (Matlao, ERPNext, Medusa) are ready and wait for the owner. AccessLobby is installing `e14653a` (PRs 345, 348 and 351) on staging |
| 24 Dec 04:26 | AccessLobby's PR 348 is merged too (`5549328`). Its staging install, with PR 345's, is not in yet. PRs 351 and 349 are next. The other teams report no change on production |
| 24 Dec 04:05 | **ERPNext's launch versions are now PIM 0.30.0 and Bridge 0.23.0**, in one production update with a pause of 15 to 20 minutes. By its page the tests passed, the image is loaded on both servers, and it waits for the owner. **Matlao plans a second release before the shop opens** (its PR 281), after the first. AccessLobby's PR 345 is merged (`99ba36c`), and its staging install is next |
| 24 Dec 03:39 | **Matlao's release is now `fdbbec5`**, not `517dcdc`. By its page, the rehearsal on its production server passed and staging runs it. It waits only for the owner: a signed-in check on staging, then the approval. We compared the two versions: no sign-in, settings or server files changed, so our client secret step still fits. Medusa means to launch `ca288fa` (Medusa 2.24.3), now on its staging. ERPNext's second update (PIM 0.30.0, Bridge 0.23.0) is going to staging. AccessLobby's nine merges still wait for GitHub's test machines |
| 24 Dec 03:07 | Read Medusa's new customer sign-in for the CETECH shop (PR 57, `0ceef02`, off until a key is set) and the shop's side of it. It fits AccessLobby: it keeps our lasting person ID and only takes a confirmed email. **GitHub's shared test machines are full**, so no AccessLobby merge has gone in yet and Matlao's release is slowed too |
| 24 Dec 02:50 | Nine AccessLobby pull requests are open for this morning's merges. None has merged yet, and staging is unchanged |
| 24 Dec 02:34 | All teams are merging waiting pull requests on the owner's word. **Matlao will choose a newer release** than `517dcdc` after four more changes; its release still goes first in the order. Medusa merged the CETECH shop's return page and payment label (`76cb4ba`), and its staging is taking them. The CETECH shop merged its sign-in code, switched off. ERPNext: nothing changed on production |
| 24 Dec 02:20 | **Staging:** on the owner's word, AccessLobby merges its waiting pull requests until 10:19 today, not 06:30. Each merge can stop staging sign-in for about a minute, also between 08:00 and 10:19 |
| 24 Dec 02:17 | The CETECH shop's sign-in is now an aim for 26 December. Its requests L1 and L2 are answered on this page, and its production switch-on is in Thursday's order of work. Nothing is filed or switched on yet |
| 24 Dec 02:02 | The ERPNext team is preparing a second update for staging: PIM 0.30.0 (merged) and Bridge 0.23.0 (in its checks). By its page, production still gets 0.29.1 and 0.22.0 first. Medusa opened a change for the CETECH shop's payments, which the Matlao launch does not need. We found nothing in these notes that changes sign-in |
| 24 Dec 01:30 | No change. By their own pages, all teams now wait for the owner |
| 24 Dec 00:58 | ERPNext's team reports that all tests of its launch version passed, and that Medusa's new servers passed their crash tests. Both still wait for the owner. No change for sign-in |
| 24 Dec 00:26 | All teams now agree on the order: Matlao's release, our client secret step, ERPNext's update before 18:45, then the hosting maintenance. Medusa's team reports delivery prices and plans set up on its new servers; there are no products yet |
| 23 Dec 23:54 | Matlao confirms the order: its release, our client secret step, then the hosting maintenance. Its release now waits only for a signed-in check on staging and the owner's approval. Medusa's team reports that Medusa answers on its three new servers since 23:27, with the old production data copied at 23:44. Its takeover, restore and practice-order tests are still to do |
| 23 Dec 23:22 | For Matlao, whose page asks whether its release can go before the hosting maintenance: **yes**. Medusa's team reports that production Medusa does not answer since 22:45 while its address moves to the new servers. The shop is closed, and sign-in is not affected. ERPNext has read our note on Thursday's order |
| 23 Dec 23:00 | **The client secret step is moved to Thursday 24 December**, with no exact time yet. Nothing changed on production. The order is now Matlao's release, a sign-in check on matlao.com, then our step. **Matlao's release no longer waits for AccessLobby** |
| 23 Dec 22:50 | ERPNext's production was not updated: no Deploy came, and it went back on with the old versions at 22:44 (its page). Its next try is planned for Thursday, before the proposed Dokploy update. Medusa's staging runs `e1feced` |
| 23 Dec 22:34 | **The update of the production Dokploy is moved**, and nothing was changed. The proposal is Thursday 24 December from 18:45, only with the owner's yes. Matlao, Medusa and ERPNext don't need to wait for it. Matlao's release now waits only for the client secret step |
| 23 Dec 22:18 | ERPNext's production update is paused and backed up, and waits for the owner's two Deploys (its page, 22:05). Matlao found code marks in the product descriptions; its fix waits for the owner. Medusa merged its last plan and delivery changes. Nothing new for sign-in |
| 23 Dec 22:02 | ERPNext's page says its production update started at 21:58, for about 30 to 40 minutes. The Dokploy update waits until ERPNext writes that it is finished |
| 23 Dec 21:46 | Medusa's team reports that the owner has created its three new servers, and that its staging now runs the launch version. The checks of delivery and the shopper's half of Mobile Money passed there. ERPNext proposed to the owner that its production update goes first tonight, with the Dokploy update straight after. None of the three production jobs has started |
| 23 Dec 21:22 | Matlao dropped its clock times: each step starts when the one before is done. It holds the matlao.com release until our client secret step and the Dokploy update are both finished or moved. Its reply on the secret is complete, so the step now waits only for the owner. Checked signed out: both Matlao staging and matlao.com open the right AccessLobby sign-in page |
| 23 Dec 21:14 | Staging runs `c26600f`, main's newest release; its install finished as the hold began. The AccessLobby team plans to update the production Dokploy, which Medusa and ERPNext also use. **Corrected at 21:15: it has not started.** PIM 0.29.1 replaces 0.29.0 as the launch version |
| 23 Dec 21:08 | Merges and staging installs are held for a planned update of the tool that installs releases |
| 23 Dec 21:05 | The Medusa team reports that the owner launches the shop on three new Medusa servers, not created yet. The shop opens only once they pass every test, even if that is after 26 December. Checked in Medusa's and Matlao's records. Nothing changes for AccessLobby: Medusa does not connect to it, and Matlao's release does not wait for those servers |
| 23 Dec 20:42 | The ERPNext team changed its launch versions to PIM 0.29.0 (released) and Bridge 0.22.0 (being released), so product pictures come from one shared store. No change for sign-in |
| 23 Dec 19:06 | Matlao recorded our answer on used renewal tokens, and says its renewal code never sends a token twice. It suggests an order for the client secret step: its release, a sign-in check, then our change. The time is not agreed yet |
| 23 Dec 18:20 | Public check passed: production and staging both answer from outside |
| 23 Dec 17:30 | Matlao's dry run of its production release (`517dcdc`) passed, by its own page. The release waits for the owner. The six launch products show in Matlao's staging shop. The first practice order needs someone signed in. AccessLobby staging can take that sign-in now, except for a minute or two during an install |
| 23 Dec 16:59 | Matlao's page says the check of its production client secret passed. The step stays pending until we have Matlao's full reply. Matlao merged clearer sign-in and join links (`0e87f6a`); read in code, they change nothing between Matlao and AccessLobby. Staging runs `35a608c`; sign-in there stopped briefly for the install |
| 23 Dec 15:54 | Read all five other repositories. The owner returned the stock count to ERPNext: 39 products, 26 with finished pages. Nothing is booked yet. No change for sign-in |
| 23 Dec 15:22 | Read all five other repositories: no change. Staging runs `43dca1c` |
| 23 Dec 14:50 | Read all five other repositories: no change that affects sign-in. Staging runs `3c0065b`. All teams wait for the owner on staging Medusa and the ERPNext production update |
| 23 Dec 14:34 | Public check at 14:26: production passed. Staging failed it, because a release was being installed there from 14:25 to 14:28; it answers again |
| 23 Dec 14:18 | Read all five other repositories. Matlao's staging is ready for the first practice order. It waits for six products to be published in staging Medusa |
| 23 Dec 14:02 | Staging runs `8aa4a39`, main's newest release. The install and its sign-in page check passed. The Matlao team was sent the client secret note at 13:53 |
| 23 Dec 13:47 | Read all five other repositories. AccessLobby's staging installs are back on. The 13:38 install stopped before it reached the server, because `main` had already moved on; the next one follows |
| 23 Dec 13:14 | Read all five other repositories. The shared staging server has space again, so staging work can go on. AccessLobby's installs there restart after a check |
| 23 Dec 12:42 | Read all five other repositories. Matlao, Medusa and ERPNext are all holding staging work until the shared server has space, so the joint tests can't start |
| 23 Dec 12:20 | AccessLobby's staging installs are paused until the shared server has space. Merging to `main` goes on without them. Staging sign-in still answers |
| 23 Dec 12:11 | Read all five other repositories. Staging disk almost full: asked for a hold on AccessLobby's merges and staging installs. Matlao's staging now has the launch changes. ERPNext's production update did not happen by 12:00 |
| 23 Dec 11:39 | Read all five other repositories. Matlao merged Mobile Money, delivery choices, policy pages and hiding suspended people. Its open sign-in link changes (PRs 268 and 269) don't change how it talks to AccessLobby |
| 23 Dec 11:35 | Updates from 10:50 to now reached GitHub late, together, because the pull request on this branch was in the merge queue. It was taken out after a browser check hung |
| 23 Dec 11:22 | The owner approved the client secret step on production. It now waits only for Matlao to confirm its side. Public addresses all answered |
| 23 Dec 11:06 | Answered Matlao's question about used renewal tokens. Read all five other repositories; Matlao, Medusa and ERPNext now publish their own launch status. Staging moved to `bf99af1` |
| 23 Dec 10:50 | Public addresses for sign-in, staging, Matlao and Medusa staging all answered. Pull request 312 merged; staging is still on `ea81bb0` while it is built |
| 23 Dec 10:35 | Matlao's staging runs M-149. Its production already has the AccessLobby account link set, so that request is closed |
| 23 Dec 10:35 | Staging pause planned for Thursday, 08:00 to 18:00 |
| 23 Dec 10:34 | First version. Read all five other repositories. Checked Matlao's M-149 against production and staging |
