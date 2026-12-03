# Operator session and organization response custody

Base: qualified main `b3e6ac1b03f130a8701e689464a87805925e5ffd`.
Relates to #76, #85 and #90; live acceptance remains open.

The operator session page accepted a valid response naming a different person,
then constructed action destinations from the requested route person. The
organization detail page similarly accepted another organization's valid detail
response while its member/invitation/history reads stayed bound to the requested
organization. Session pagination additionally accepted unrelated continuation
handles on empty/short pages, repeated rows and rows at/before its request cursor.

The web decoders now require an explicit expected person or organization. The
actual page callers pass their validated route ID; missing or mismatched targets
fail unavailable. Session pages enforce the API's canonical ascending UUID order,
strict advancement after the requested cursor and a continuation equal to the
last rendered row of a full25-row page. Uppercase valid requested IDs still match
the API's canonical stored IDs. API routes, store transactions and mutation
authorization are unchanged.

Before the correction, all14 existing groups passed and four new custody groups
failed. After correction, the focused suite passes19/19, including an owned
loopback native HTTP group serving deliberately mismatched and matching JSON
responses. Full web269/269 and TypeScript checking pass. The first corrected
test run also revealed an invalid uppercase-negative fixture made only of
numeric UUID characters; that fixture now uses alphabetic UUID characters.
No runtime assertion was removed to obtain the passing result.

These are response-custody defenses. They do not demonstrate a live API producing
wrong-person/organization data, a native transport exploit or an authorization
bypass: the unchanged API independently refuses foreign mutation handles.
Stored session-ending/last-owner/invitation-recipient/grant/CSV boundaries were
read within this finite review; accepted B3 native checks were not replayed as
new host results. This work adds no organization or session authority.

New exact-head/main CI and source-bound publication remain required. No protected
host, IAM, WordPress, mail, provider, backup or physical device was touched.
Production remains **NO_GO**. Cursor continues as sole serialized host operator.
