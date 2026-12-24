# Signed-in pages with many people at once, 24 December 2026

Local copy only: main `fdd479ec`, production builds of the API and website, PostgreSQL 16, all on one 4-core machine that also made the requests. Staging and production were not touched. Script: [`signed-in-load.mjs`](../../../infra/scripts/signed-in-load.mjs).

**Data.** 5,000 people, 400 organizations (one with at least 1,500 people), 300 apps and each person's app grants. 200 of those people asked for pages; the app manager pages were asked for by the 40 owners. Each worker asked for a page, read all of it, then asked for the next, for 8 seconds per step.

**Result.** All 40,052 pages were complete. None failed, and none said that a part could not be loaded. 95% of pages arrived within:

| Page | 1 at a time: p95 | 10: p95 | 25: p95 | 50: p95 | Pages per second at 50 |
| --- | --- | --- | --- | --- | --- |
| Home /account | 28 ms | 151 ms | 351 ms | 686 ms | 92 |
| Apps /apps | 28 ms | 161 ms | 408 ms | 737 ms | 82 |
| Switch /switch | 13 ms | 55 ms | 144 ms | 304 ms | 239 |
| Identity /identity | 17 ms | 100 ms | 315 ms | 544 ms | 121 |
| Security history | 17 ms | 82 ms | 186 ms | 350 ms | 174 |
| Organizations /contexts | 18 ms | 84 ms | 239 ms | 507 ms | 123 |
| Own organization | 40 ms | 249 ms | 599 ms | 953 ms | 65 |
| Large organization, 1,500 people | 25 ms | 99 ms | 254 ms | 495 ms | 127 |
| Large organization, structure | 19 ms | 83 ms | 195 ms | 409 ms | 161 |
| Developer tools /apps/manage | 20 ms | 111 ms | 273 ms | 584 ms | 111 |
| One managed app | 30 ms | 156 ms | 398 ms | 742 ms | 87 |
| App usage totals | 22 ms | 120 ms | 295 ms | 586 ms | 113 |

Between 10 and 50 at a time the number of pages per second stays about level and the waiting time grows in step. That fits one website process reaching its limit rather than a slow query (not measured directly): the page of the 1,500-person organization is as quick as the others.

**Time limit.** The script fails when 95% of pages take longer than 500 ms with 10 people at a time. It is run by hand before a large opening or after a change to how pages load data. It is not in CI, where shared machines make timings vary.

**First visits on a slow phone.** An emulated phone (390 px, processor slowed 4 times, 1.6 Mbit/s, 150 ms delay), each page once with an empty cache:

| Page | Largest content shown after | Layout shift |
| --- | --- | --- |
| Home, signed out | 0.8 s | 0 |
| App directory (no apps listed) | 0.7 s | 0 |
| Help | 0.7 s | 0 |
| Home, signed in | 0.7 s | 0 |
| Apps | 0.9 s | 0 |
| Security | 0.7 s | 0 |

**What this does not show.** Speed on the real servers, over the internet or through Cloudflare. Signing in, which Keycloak does. Saving changes. Real visitors' speed (EA-006). The per-person request limits were raised, because 200 people stood in for many. The security page's list of sign-in methods had no Keycloak behind it.

**Next.** The same pages on staging, which needs a test account there and a quiet moment.
