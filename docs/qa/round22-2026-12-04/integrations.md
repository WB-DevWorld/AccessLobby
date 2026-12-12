# Round22 — current consumer onboarding and retained WordPress gates

Read baseline main `a90c5ebec0b5ccc17540ad8162526fe3093bbf61`, tree
`3372eff6fd33beebc83d6ec75903ddf1e023bd59`, and canonical evidence
`8de68f9003fd9a71e85f72909d0e2688f3362914`. This covers consumer/receipt
integration and the WordPress/reusable integration areas: R3.04, R3.08, R3.09,
R3.10. No new protected evidence was available to this author.

## Concrete corrected gap: legacy instructions on the current consumer path

Before this change, reference-consumer-staging.md's primary preparation steps
said to manually create the IAM client, edit `ALLOWED_CLIENT_IDS` and redeploy
the API. It then instructed installing the current consumer. The general
onboarding page also described the manual operator path as current and said a
client absent from that list was refused. The separate README and existing
first-party contract already required registry/admission for this consumer.

The mismatch is confirmed by the actual production wiring, not by a guessed
cause for the installed502:

- `ApplicationStore.allowedClient` admits a legacy allowlisted client when no
  registry row exists, and prioritizes an existing registry row over fallback.
- The consumer callback always requests `x-accesslobby-session-receipt:1` on
  `/v1/me`; receipt refusal does not trigger an unnegotiated retry.
- main.ts constructs PeerSessions with an admission callback calling
  `ApplicationStore.entry` for non-web clients. That entry requires an active
  first-party application and the current person's applicable entry policy.
- `PeerSessions.issue` refuses when that admission callback is false. Merely
  adding a client to the legacy allowlist, or keeping the consumer's
  `APP_ENTRY_REQUIRED=false`, cannot satisfy this receipt boundary.
- Compose actually permits an explicit `OIDC_CLIENT_ID`; its old runbook said
  the file fixed `reference-consumer`. The source uses a default, not a fixed ID.

The existing instructions now use the reviewed first-party registry/admission
path for a current consumer, preserve the legacy pilot within its actual
compatibility scope, and direct an already-active client to readback instead of
duplicate registration/requeue/redeployment. The legacy manual representation
procedure remains explicitly labelled. The current WordPress platform profile
has its own section rather than being nested under that legacy heading.

The revised staging runbook preserves deliberate image selection, current
controlled account entry, peer-local denial and independent logout controls.
It does not require enabling public registration, rewriting SMTP/verification
policy or replacing an image to obtain diagnostic fields. Existing scoped
standalone runtime diagnosis is linked instead of a new tool or repeated plan.

This is an instructions/implementation contradiction, not a new runtime
vulnerability or a reproduced native transport failure. No runtime change or new
runtime test was necessary. Validation checks every local Markdown link target,
`git diff --check`, and byte equality of API receipt/admission code, consumer
server and Compose against the baseline. No accepted suite was rerun for count.
The historical consumer502 still has cause UNKNOWN; neither these instructions
nor a successful current connectivity probe establish its earlier cause.

## WordPress: exact independent remaining gate, no speculative source change

Reviewed the existing Controller/OIDC/Store/Sessions and security/recovery
contracts against the accepted estate/qualification-mailbox evidence. No new consequential
source defect was established. Preserve the accepted explicit linking, collision
refusal, genuinely verified Join and scoped three-site SSO/logout results; the
expired reverse-logout control remains an expired precondition, not a passing
independent-control result. The accepted targeted verification does not prove
unassisted public signup. Those accepted tests were not repeated.

The next operator work is the missing installed-stack/cache/security/subdirectory
and actual emergency/rollback coverage on the exact controlled site and plugin
bytes, with a current recoverable site baseline and the actual trusted HTTPS/IP
route. Existing alpha.9 recovery preflight does not inherently require changing
IAM26.7.4 or selecting a26.8.2 transition. New connector behavior requires its own
deliberate compatible installed-artifact selection; a version label or source CI
alone does not establish that selection. Preserve hybrid/JIT-off/enforced-off,
legitimate users/mappings/roles/orders and the site's guest-checkout policy.
Ordinary authentication rollback must not rewind newer commerce data. An exact
valid independent control is needed for an affected new logout case.

No actual host, WordPress, realm/client, mail, fixture or provider download was
created or changed here. No activation was requeued. External-publisher privacy,
pairwise/consent and unsupported estate profiles are not made complete by this
first-party conformance correction; POII/DonLoft adoption is not a prerequisite
or a claimed result. Installed integration and production gates remain open.
