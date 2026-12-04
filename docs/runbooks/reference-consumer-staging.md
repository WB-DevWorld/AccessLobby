# Separate reference consumer in staging

This independent OIDC consumer owns its local accounts, sessions and resource
policy. It is a conformance fixture, not proof of production peer adoption.
Keep `GRANTED_PERSON_IDS` empty for the peer-local denial test; its in-memory
accounts, links, notes and sessions disappear on restart.

## Continue the existing installation before preparing a new one

The current mission already has a separate HTTPS consumer and a succeeded
activation job `9057fab6-36be-4ece-a58b-85fd8666f72b`, attempt1. Its historical
callback502 did not establish a local account/session and its thrown cause
remains unknown. Read the actual installed source, digest, client, exact routes,
registry/admission and current protected logs first. Do not create another client,
requeue activation, redeploy or change an entry policy merely to repeat setup.
A current public health or metadata read cannot diagnose that earlier callback.
Use the latest canonical execution batch; the steps below govern only a
separately selected compatible installation or a genuinely new approved client.

## Select a compatible image and reviewed first-party client

1. Record the selected qualified application source and the immutable
   `ghcr.io/wb-devworld/accesslobby-reference-consumer@sha256:...` reference from
   its release record. A newer main commit, operator tool or published image does
   not select an installation. Preserve the previous digest and rollback scope.
2. Reuse the existing approved consumer origin/client when continuing that exact
   fixture. Only a genuinely new approved fixture needs another distinct HTTPS
   origin and a unique, unreserved client ID. Do not repurpose the working pilot
   or invent a replacement for the already-activated request.
3. For a new current-profile client, follow the **first-party app request and
   admission path** in [consumer onboarding](../consumer-onboarding.md): exact
   callback `/callback`, return `/` and implemented `/backchannel-logout` on the
   consumer origin; recorded hostname proof; independent first-party review;
   protected activation and exact native IAM/registry readback. Read the actual
   approved admission policy and satisfy the controlled person's entry through
   the existing owner-managed product controls. Activation grants no person
   entry automatically. Keep generated environment data and scoped credentials
   private. An existing matching active request is inspected, not activated again.
4. Do not substitute a manually created IAM client and `ALLOWED_CLIENT_IDS`
   change for that registry/admission path. Legacy allowlisting can admit token
   resolution when no registry row exists, but the current production API also
   requires application entry for a non-web client's negotiated receipt.
   The current consumer always requests that receipt and never retries without
   it after refusal. `APP_ENTRY_REQUIRED=false` does not bypass receipt admission.
   Registered active first-party clients need no per-app allowlist redeployment.
   Peer-local `GRANTED_PERSON_IDS` remains a separate resource-denial fixture.

The old manual IAM/allowlist recipe is a legacy pilot compatibility procedure,
not preparation for the current receipt-aware consumer. Preserve an accepted
older pilot within its exact supported API/session profile; do not change it
or disable receipt negotiation to make a new client appear compatible.

## Install only the deliberately selected separate service

1. For an authorized new service use `compose.consumer.dokploy.yaml`, automatic
   deployment off, qualified `CONSUMER_IMAGE`, exact `CONSUMER_ORIGIN`,
   `OIDC_ISSUER`, `ACCESSLOBBY_API_URL` and the actual approved `OIDC_CLIENT_ID`.
   The Compose file allows an explicit client ID and only defaults it to
   `reference-consumer`; it does not fix that ID. Set `APP_ENTRY_REQUIRED=true`
   for the approved registry consumer. Keep `GRANTED_PERSON_IDS` empty and
   `PUBLIC_REGISTRATION_ENABLED=false` unless a separate registration case is
   already authorized and qualified. These are not changes to an existing pilot.
2. Route only that consumer's HTTPS origin to its container port4000, path `/`,
   without strip-path or a published host port. It uses public configured HTTPS
   OIDC/API endpoints and requires no database network or credentials. Read the
   selected service's preview and actual installed digest before browser tests.
3. For the selected artifact check home, anonymous private denial, invalid
   callback refusal and `/login`'s exact approved client/callback. Complete the
   controlled existing person's genuine Code+PKCE flow; select peer-local account
   creation only when that exact fixture needs it. Prove stable AccessLobby
   mapping, explicit older-account linking where applicable and peer-local403
   despite valid central identity/admission. Public Join/email verification is
   a separate authorized case, not a reason to enable registration or change
   realm SMTP/verification policy during consumer diagnosis.
4. Qualify only the affected sign-out/outage cases. App-only sign-out preserves
   another valid connected session; shared current-browser sign-out ends the
   participating matching sessions. Invalid/replayed/unrelated events do not end
   an independent valid control. Record actual receipt check/grace/expiry bounds
   and re-entry, without extending a token lifetime or replaying accepted estate
   tests just to refresh a summary. Preserve distinct peer-local permissions.
5. Record selected source/digest, actual registered representation hash, API
   version, UTC bounds, fixture disposition and categorical outcomes privately
   redacted. Stop promotion on failure. A consumer conformance result does not
   prove POII/DonLoft adoption, all-device logout or production acceptance.

For rollback, preserve the selected prior image, existing app/client, registry
history, mappings and accepted pilot. Do not delete an existing client or rewind
other app data as cleanup. A new disposable fixture's suspension/removal needs
its actual recorded disposition and existing controlled operator procedure.

## Diagnose the existing consumer without replacing it

Only health routes and diagnostic records actually present in the installed
consumer can be used as its application observations. Qualified source may have
`/health/live`, `/health/ready`, safe `X-Request-Id`/`consumer.request` records and
fixed uncaught-callback stages that an older installed image lacks. Correlate
what exists with private proxy/container logs; a missing matching application
record is not, by itself, proof of the failure's root cause.

The separately qualified [runtime reader](../qa/round21-2026-12-04/consumer.md)
can stream pinned standalone bytes to a one-off Node process inside the unchanged
approved consumer, using inherited environment/trust and protected stdout/stderr
custody. It makes four bounded unauthenticated metadata/JWKS/API reads, with no
login, token exchange, callback, account, activation or installation. Unsupported
runtime/trust/configuration is evidence, not permission to replace the image,
inject a CA or bypass verification. Current connectivity does not establish the
cause of the old502 or successful signed-in conformance.
