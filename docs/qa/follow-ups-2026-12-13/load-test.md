# Gentle load test on new staging, 13 December 2026

**Target:** new staging only (`staging.accesslobby.com`, `stagingapi.accesslobby.com`, `stagingiam.accesslobby.com`), running main `50935c1`. Production was not touched. **Window:** about 15:20–15:40 UTC.

**Method.** Run from the built-in browser on the owner's computer (this container and the device shell cannot reach staging). Each step is closed-loop: N workers each send one request, wait for the full reply, then send the next, for 20–30 s. Steps: 1, 5 and 10 at a time. A step stops early above 5% errors. Only anonymous GETs that are not rate-limited and write nothing: web pages `/`, `/help`, `/privacy` and `/robots.txt`; the API's `/health/live` and `/health/ready` (one `SELECT 1`); Keycloak's discovery document and signing keys through the gateway. No sign-ins, sign-ups, sessions or budgeted API routes. API requests were `no-cors` from the IAM origin (the API's own CSP blocks script fetches on its pages), so their status codes are opaque; a network failure still counts as an error. All requests went through Cloudflare. Times include the owner's internet connection: a cached `/robots.txt` took a median of about 190–300 ms.

| Target | At a time | Requests | Per second | Median | p95 | p99 | Max | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| API health (live + ready) | 1 | 124 | 6.1 | 161 ms | 188 ms | 206 ms | 306 ms | 0 |
| API health (live + ready) | 5 | 594 | 29.5 | 166 ms | 199 ms | 242 ms | 370 ms | 0 |
| API health (live + ready) | 10 | 1,175 | 58.5 | 167 ms | 208 ms | 231 ms | 259 ms | 0 |
| Sign-in discovery + keys | 10 (repeat) | 1,403 | 46.8 | 178 ms | 263 ms | – | 2.6 s | 0 |
| Web pages `/`, `/help`, `/privacy` | 10 (repeat) | 703 | 27.9 | 350 ms | 556 ms | 883 ms | 893 ms | 0 |
| Web `/robots.txt` | 10 | 1,284 | 51.2 | 190 ms | 242 ms | 473 ms | 587 ms | 0 |

First pass (pane hidden, cold): web pages at 1, 5 and 10 at a time gave 50, 172 and 383 requests, all 200, with p95 2.0–2.5 s; sign-in discovery at 1 and 5 gave 53 and 270, all 200. One discovery request at 10 at a time took 75.9 s; the repeat a few minutes later (1,403 requests) had none over 3 s, so it was most likely a stalled browser connection, not the server. It is recorded, not explained.

**Reading.** At 10 at a time nothing failed or slowed down sharply. The API's health routes are flat (p95 about 200 ms at 58 per second), and server-rendered pages cost about 150–350 ms more than a static file. This is a gentle check of the anonymous paths, not a capacity ceiling: signed-in pages, sign-in itself and database-heavy API routes were not loaded, and the owner's connection limits the request rate. The server's CPU and memory were not watched during the test.

**Next.** A heavier test needs a host-side load tool, a test window the owner agrees and, for signed-in routes, disposable test accounts. Before group onboarding, also watch the host's CPU and memory while it runs.
