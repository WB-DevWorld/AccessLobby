# Keep public pages near visitors

For the owner, in Cloudflare. Reason and limits: [PERF-001](../handoff/decisions/PERF-001.md). Try it on staging first. Status: **not switched on anywhere**; the steps follow Cloudflare's documented cache rules and have not been tried on this account.

1. Cloudflare > the domain > **Caching** > **Cache Rules** > **Create rule**. Name it `Public pages`.
2. **When incoming requests match**, custom expression, with the website's own host name:

   ```text
   (http.host eq "staging.accesslobby.com" and http.request.method in {"GET" "HEAD"} and http.cookie eq "" and http.request.uri.query eq "" and not starts_with(http.request.uri.path, "/api/"))
   ```

3. **Cache eligibility:** Eligible for cache.
4. **Edge TTL:** use the cache-control header if present, bypass cache if not. Add a status code rule: **500 and above, no store**. The page shown during an install must never be kept.
5. **Browser TTL:** respect origin.
6. Save. The website decides which pages: only those that answer with `Cloudflare-CDN-Cache-Control: max-age=300` may be kept.

## Check

- Open `/products` twice in a private window without signing in. In the browser's network list, `cf-cache-status` says `HIT` the second time.
- Sign in and open the same page: it must say `BYPASS` or `DYNAMIC`, and show your account.
- `/account` never says `HIT`.

## Undo

Switch the rule off, then **Caching** > **Configuration** > **Purge everything**. A page is never older than five minutes.
