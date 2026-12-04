# Round20 — ordinary account history continuation

Baseline: actual main `2ef8d757799d0f64acb7ce8b6209649fc17104ce`, tree
`821cc5819e11b873939f3a8ae4f94ade5b9c71c4`.

An older history link can stop working when its own anchor leaves the visible
30-day window or is removed by bounded retention cleanup. The account store
correctly refuses that anchor with `400 invalid_account_security_cursor`.
Previously, the history page's failed-read panel offered only Retry, which
requested the same invalid continuation again. Its Latest entries link existed
only after a successful read. A malformed continuation similarly gave no direct
reset link.

The failure states now offer a direct Latest entries link to
`/security/history`, dropping the stale cursor. The existing retry remains for
temporary failures. No automatic second request or successful empty history is
invented. The first-page failure panel retains its existing retry behavior.
This is a page-navigation correction, not an authentication or storage change.

Scoped review of `AccountSessionsStore` found no additional material authority
defect: the portal application/person/provider-link locks, current cutoff and
revocation checks, Round19 final-read expiry checks, own-only bounded keysets,
snapshot-specific ending, idempotency and bounded retention remain in place.
The existing native PostgreSQL lock-wait controls were read, not rerun as new
Round20 evidence. Their prior accepted outcomes retain their original scope.

Validation on the changed checkout:

- Web TypeScript 5.9.3 `tsc --noEmit` passes.
- Existing account-session and account-continuation suites pass all 12 tests,
  with zero skips. These verify the unchanged parser, ending and authentication
  continuation contracts; they are not a browser observation of the new link.
- `git diff --check` passes. No new mirror test was added for this small,
  reversible link change.

Dependencies were reused from the exact matching installed lock; no dependency,
schema, role, grant, session policy or protected system changed. Source/page
inspection establishes the missing-link trigger; no new production browser,
fresh owned host client or installed account acceptance was run. The existing
selected-installation and fresh-owned-client dependencies remain. Production
remains NO_GO.
