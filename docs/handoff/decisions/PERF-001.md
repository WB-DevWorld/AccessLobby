# PERF-001

**25 December 2026 UTC · Implemented in source · Owner's request of 25 December to fix every audit finding · Public pages may be kept near the visitor for five minutes**

- **Problem.** Every public page was made anew for every visitor, 0.24 to 0.57 s before the first byte from staging.
- **Decision.** A plain visit (no cookie, no question in the address) to a public page that is the same for everybody answers with `Cloudflare-CDN-Cache-Control: max-age=300`. Browsers still ask each time. `/directory` is left out because it counts visits; signed-in pages keep `no-store`.
- **Cost accepted.** The page's one-time script code (CSP nonce) is shared for those minutes. These pages repeat nothing from the request, so there is nothing to inject.
- **To switch it on.** Nothing is kept until a Cloudflare cache rule makes these addresses eligible: "Eligible for cache", use the origin's header, bypass when a cookie is present, and never store answers of 500 and above. Owner's step.
- **Two servers.** `API_COPIES` divides every request limit between API copies, so two together allow what one did. Since 28 December 2026 the sign-in gateways divide their rates too: undivided, two servers allowed twice as many password tries a minute per address. Their bursts stay whole, because halved ones refused a tenth quick sign-in from one address in the rehearsal.
- **Reversal.** Delete the rule; the header then does nothing.
