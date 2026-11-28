# Round five: investigation, invitations and participating sessions

Status: implemented candidate; source, CI and live acceptance are separate gates.

The owner expanded the parallel round to ten features while Cursor continues live qualification. This round retains the existing identity, organization, application-entry and peer-local authorization boundaries. It adds no operator grant mechanism, organization hierarchy, email invitation, consent withdrawal, external-publisher activation or new authentication method.

| Feature | Interface |
|---|---|
| Directory status filters | Operator console → People, Organizations, Applications |
| Person relationships | People → person → Inspect relationships |
| Recorded app readiness | Applications → app → Check readiness |
| Reference receipt participation | Fresh reference-consumer sign-in and protected requests |
| Web receipt participation | Fresh AccessLobby sign-in and protected requests |
| Invitation links | Organization invitation → Share invitation; `/invitations/:id` |
| Own application assignments | Account → My app access |
| Operator access directory | Operator console → Operator access |
| Organization roster filters | Organizations → organization → Members → Filters |
| Owner grant download | Developer tools → app → Entry grants → Download grants CSV |

## Read authority and bounded investigation

New and touched investigation reads retain the current first-party operator gate through the database projection. Person and current role rows are locked in the established order; verified bearer expiry, identity linkage, person cutoff and recorded shared logout are checked under those locks and again before return where a later query may wait. Ordinary organization ownership or application ownership does not confer this authority. Searches and filters are exact validated scalar query parameters with native keyset pages.

Person relationships expose existing membership and owned-app metadata only. Readiness describes stored proof/review/activation records; it does not perform public DNS, IAM or consumer health probes. A readiness result never activates a client or proves peer resource access. Operator access shows recorded role grants and effective status; assigning/revoking roles remains protected host tooling.

## Receipt client compatibility

Both clients opt in through the established `x-accesslobby-session-receipt: 1` identity request. Only genuinely absent optional data permits the older-API behavior. Malformed advertised receipts or current-API denial fail the new sign-in closed; neither client retries without negotiation to evade admission. Capabilities stay in reference-server memory or the existing encrypted HttpOnly web cookie and never reach JavaScript, HTML, URLs or logs.

The exact `accesslobby-web` account portal retains its existing availability to an otherwise eligible active person without an ordinary consumer grant. It is where people manage their access. Receipt issuance/status still enforce configured client admission, existing registry status/trust precedence, person status/cutoff, signed session and expiry. Every other consumer retains the existing application-entry predicate. This does not grant entry or resource permissions in any peer.

Negotiated sessions use the existing 30-second status interval and at most 90 seconds since successful checking, capped by the issued receipt and authentication expiry. A cold web process checks immediately; restarts and clock rollback cannot restart grace. Single-flight and bounded server state limit traffic. Definitive denial remains terminal for the old receipt; fresh authentication is distinct. The web proxy and protected reads never issue `Set-Cookie`, so a delayed denial cannot erase a fresh login. A dead encrypted cookie may remain until normal expiry, explicit logout or a new callback; it supplies no protected authority.

Existing unnegotiated cookies remain readable. New receipt-backed cookies use the same encryption, cookie name, key and expiry but keep the token inside a versioned `receiptSession` envelope, without a legacy top-level `accessToken`. The normalizer rejects mixed or malformed receipt payloads. An older reader cannot extract a token after rollback, so it requires fresh authentication rather than reviving an ended receipt as a legacy session. Protected access and explicit logout use the same envelope validation; logout scope choices remain unchanged.

## Invitation and application-access boundaries

An invitation URL contains its opaque record ID, not a bearer credential. Only its existing intended recipient may inspect or respond; GET never accepts it. The normal seven-day expiry and organization membership safeguards remain. Sign-in may carry only an exactly validated local invitation path in the sealed flow; arbitrary return destinations are refused. This is still an existing-person-ID invitation system.

My app access projects only the current person's explicit grant assignments, including their own expired/revoked history. Hidden/inactive app metadata requires that relation. Launch URLs appear only under current active first-party admission and approved-origin checks. Assignments are broad entry information, not app-local roles or data-sharing consent.

Owner grant CSV uses the same current owner/authentication fence as the grant directory. It returns nine fixed fields, at most 1,000 rows and 1 MiB, with count/truncation headers. The result describes that read, not a snapshot across later mutations. Native download responses are private/no-store/nosniff and cannot export another owner's app.

## Delivery boundary

No migration, live role grant, image promotion, DNS/mail/realm change or WordPress mutation is required by the source work. Actual staging promotion uses a separately qualified immutable release. Cursor retains its existing live fixtures and current application pins until that handoff. Issue90 tracks all ten features; prior release and private-console gates remain open.
