# Twelve major AccessLobby workflows — round18, 3 December 2026

Continue the existing sixty-task, shared72-active-hour mission from actual main
9f15350436f20d09552cb75c5af2c4fb034db0ef. Round17 publication is qualified in
canonical evidence b32063378a40b7706f521bcf3f00f62881fe59da; changed round18
bytes require fresh head/main/publication qualification. This is execution of
the existing plan, with substantive fixes where reproducible defects exist.

| Area | Implemented or verified result | Actual proof and remaining boundary |
|---|---|---|
|01 Native sign-in/callback continuity|Verified first-party state/code, cookie and old-response custody; independent consumer correction is below.|27 focused web groups and6 real production-Next signed-loopback HTTP groups; selected-host sign-in remains separate.|
|02 Own authentication/signed identity|Reject present malformed/empty signed SID instead of silently treating it as legacy absence; preserve genuine absence and opaque SID.|Real RS256/HTTP-JWKS failure before correction; final signed/API and own-authentication process controls pass. No upstream provider or policy change.|
|03 Recorded sessions/ending/history|Bind ordinary session pages to canonical ordered inspected handles/request anchor; only a full page's final record can supply continuation. Refuse incomplete session-end acknowledgement.|Four web regression groups fail before and pass after; native session/snapshot/retry/independent-control checks pass. History retains opaque event ordering.|
|04 Organizations/invitations|Refuse incomplete invitation acknowledgements; preserve genuine completed200/201. Verify recipient, membership, last-owner, expiry and transaction fences.|25 focused web and43 owned PostgreSQL groups pass; no actual organization/invitation changed.|
|05 Owner applications/grants|Project grant CSV expiry after the final COMMIT reply; refuse expired-bearer export disclosure.|Real PostgreSQL delayed-reply regression fails before and passes after; stored grants and admission remain separate.|
|06 Operator administration/exports|Read-only operator results refuse bearer expiry during the final COMMIT reply; mutation transactions are untouched.|55 affected native API/65 web groups pass; no mutation retry/rollback or instantaneous concurrent-revocation guarantee is inferred.|
|07 Independent consumer|Reject repeated state/code before exchange or identity work, including equal duplicate values.|Actual signed callback returned303 instead of400 before; focused12 and full84 consumer tests pass. Historical deployed502 remains unexplained/unreplaced.|
|08 WordPress integration|Require current ID/access proof initially and recheck token/receipt deadlines and backward clock after OIDC I/O, before local account resolution.|Eight mandatory real-PHP process cases with exact rejection stage/counters; local PHP NOT RUN, hosted8.3/8.4/8.5 required. Later WordPress DB transaction expiry and estate are separate.|
|09 Private IAM/recovery|Verified actual engine-version and interrupted-recovery disable guards; no unnecessary helper change.|79 existing private-IAM tests pass. Published26.8.2 remains unselected versus reported installed26.7.4; trusted-TLS human MFA/recovery not accepted.|
|10 Backup/monitoring|Refuse conflicting HTTP framing, duplicate/nonfinite JSON and mismatched/unverified/wrong-environment backup receipt pairs.|Seven initial failures reproduced;145 operations tests and independent producer/consumer review pass. No provider access, capture, restore or mail performed.|
|11 PWA update/offline|Retry initial worker registration after reconnect; constrain offline fallback to current/retained owned caches.|Four regression failures before correction;42 PWA cases, actual worker/Chromium and same-document recovery pass. Original clock-control failure retained and repaired.|
|12 Accessible/understandable actions|Verified existing responsive navigation, ordinary text, pointer/keyboard/native form controls; no cosmetic change to fill the count.|25 real Chromium experience groups and6 account/PWA groups pass; no physical-device or WCAG-conformance claim.|

The [QA packet](../qa/round18-2026-12-03/README.md) and integrated report preserve
original failures, exact runtime component trees, positive compatibility controls,
independent reviews and scope. Integrated local verification passes280 API,
285 web and84 consumer cases,145 operations and79 private-IAM cases,
the default production builds/typechecks,87 joined PostgreSQL/compiled-Nest/
production-Next/Chromium groups and6 signed-loopback authentication HTTP groups.

No dependency/lockfile, schema/migration, durable identity, operator grant, realm,
SMTP configuration, provider/schedule, WordPress estate, installed pin or live
device changed. Production remains **NO_GO**. Cursor retains the sole serialized
protected-host lane and working private SSH-agent route.
