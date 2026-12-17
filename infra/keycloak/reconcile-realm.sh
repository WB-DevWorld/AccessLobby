#!/usr/bin/env bash
set -euo pipefail

: "${IAM_ADMIN_USERNAME:?set IAM_ADMIN_USERNAME}"
: "${IAM_ADMIN_PASSWORD:?set IAM_ADMIN_PASSWORD}"

server="${IAM_INTERNAL_URL:-http://iam:8080}"
realm="${IAM_REALM:-accesslobby-first-party}"
registration="${PUBLIC_REGISTRATION_ENABLED:-false}"
verify_email="${IAM_VERIFY_EMAIL:-false}"
reset_password="${IAM_RESET_PASSWORD_ENABLED:-false}"
login_theme="${IAM_LOGIN_THEME:-accesslobby}"
display_name="${IAM_DISPLAY_NAME:-AccessLobby}"
# Realm-wide OIDC access-token lifespan in seconds, for every client without its
# own override. The owner approved 900 (15 minutes) on 11 December 2026 as a
# stop-gap until the ADR 022 session design lands. Keep this default equal to
# realm.template.json and request-fixture-recovery-email.mjs.
access_token_lifespan="${IAM_ACCESS_TOKEN_LIFESPAN:-900}"
# Open sign-up without email proof creates accounts that peer apps refuse
# (ADR 028). Only disposable local or CI realms may opt out; no deployment
# Compose file passes this variable.
allow_unverified="${IAM_ALLOW_UNVERIFIED_REGISTRATION:-false}"
# Sign-up asks people to tick "I agree to the Terms of service" (the engine's
# registration "Terms and conditions" step). Keep false until the reviewed legal
# pages are hosted and saved at /admin/legal; the box links to them.
terms_required="${IAM_TERMS_ACCEPTANCE_REQUIRED:-false}"
# How long a verification link works. The engine default is 5 minutes, which is
# shorter than many mail deliveries. Equal to the engine's login timeout and to
# flowSeconds in apps/web/lib/oidc.ts.
verify_link_lifespan=1800
# "Keep me signed in on this device for 30 days" (SES-004): only for a person who
# ticks it. Never above maximumSessionLifetimeSeconds in apps/api/src/logout.ts,
# or a sign-in AccessLobby ended could work again. Keep equal to
# realm.template.json and to the number in the login theme's rememberMe text.
remembered_session=2592000
# Rules for every new or changed password (A3 in the 13 December launch review).
# Existing passwords keep working; the rules apply when one is set. Keep equal to
# realm.template.json and to the hint in the login theme's messages.
password_policy='length(12) and maxLength(128) and notUsername and notEmail'
# Sign-in events are kept 90 days and administrator changes are recorded, without
# their full request bodies, for investigations. Keep equal to realm.template.json.
events_expiration=7776000

validate_boolean() {
  case "$2" in
    true|false) ;;
    *) echo "$1 must be true or false" >&2; exit 2 ;;
  esac
}

validate_nonempty() {
  if [[ -z "$2" ]]; then
    echo "$1 must not be empty" >&2
    exit 2
  fi
}

# Plain decimal seconds only: no sign, unit, exponent, whitespace or leading zero.
validate_lifespan() {
  if [[ ! "$2" =~ ^[1-9][0-9]{1,3}$ ]] || (( $2 < 60 || $2 > 3600 )); then
    echo "$1 must be a whole number of seconds from 60 to 3600" >&2
    exit 2
  fi
}

validate_boolean PUBLIC_REGISTRATION_ENABLED "$registration"
validate_boolean IAM_VERIFY_EMAIL "$verify_email"
validate_boolean IAM_RESET_PASSWORD_ENABLED "$reset_password"
validate_boolean IAM_ALLOW_UNVERIFIED_REGISTRATION "$allow_unverified"
validate_boolean IAM_TERMS_ACCEPTANCE_REQUIRED "$terms_required"
if [[ "$registration" == true && "$verify_email" != true && "$allow_unverified" != true ]]; then
  echo 'PUBLIC_REGISTRATION_ENABLED=true requires IAM_VERIFY_EMAIL=true: apps refuse accounts whose email is not verified' >&2
  exit 2
fi
validate_nonempty IAM_LOGIN_THEME "$login_theme"
validate_nonempty IAM_DISPLAY_NAME "$display_name"
validate_lifespan IAM_ACCESS_TOKEN_LIFESPAN "$access_token_lifespan"

kcadm=/opt/keycloak/bin/kcadm.sh
umask 077
kcadm_config_dir=$(mktemp -d /tmp/accesslobby-kcadm.XXXXXX)
trap 'rm -rf -- "$kcadm_config_dir"' EXIT
kcadm_run() {
  "$kcadm" "$@" --config "$kcadm_config_dir/config"
}

# Inspect configured brokers, including hidden, disabled and organization ones,
# and external user storage. Never remove providers or migrate existing users.
require_own_authentication() {
  # JSON whitespace is space, horizontal tab, CR and LF only. POSIX [:space:]
  # additionally accepts form-feed and vertical-tab, which are invalid JSON.
  local providers storage empty_array=$'^[ \t\r\n]*\\[[ \t\r\n]*\\][ \t\r\n]*$'
  if ! providers=$(kcadm_run get identity-provider/instances -r "$realm" -q first=0 -q max=1 2>/dev/null) ||
     [[ ! "$providers" =~ $empty_array ]]; then
    echo 'Own-authentication policy refused: identity-provider inventory is not empty or unavailable' >&2
    exit 1
  fi
  if ! storage=$(kcadm_run get components -r "$realm" -q type=org.keycloak.storage.UserStorageProvider 2>/dev/null) ||
     [[ ! "$storage" =~ $empty_array ]]; then
    echo 'Own-authentication policy refused: user-storage inventory is not empty or unavailable' >&2
    exit 1
  fi
}

# Verification and password reset only work when the engine can send mail. Check
# that a mail host and sender exist before switching either on. The realm
# document is never printed: it names the mail account.
require_mail_settings() {
  local document
  if ! document=$(kcadm_run get "realms/$realm" 2>/dev/null) ||
     ! grep -Eq '"host"[[:space:]]*:[[:space:]]*"[^"]+"' <<<"$document" ||
     ! grep -Eq '"from"[[:space:]]*:[[:space:]]*"[^"]+"' <<<"$document"; then
    echo 'IAM_VERIFY_EMAIL=true requires working email settings (host and sender) in the realm first' >&2
    exit 1
  fi
}

require_verify_link_lifespan() {
  local document
  if ! document=$(kcadm_run get "realms/$realm" 2>/dev/null) ||
     ! grep -Eq "\"actionTokenGeneratedByUserLifespan\.verify-email\"[[:space:]]*:[[:space:]]*\"${verify_link_lifespan}\"" <<<"$document"; then
    echo "Realm reconciliation mismatch for the verification link lifespan; expected ${verify_link_lifespan}" >&2
    exit 1
  fi
}

ready=false
for _ in $(seq 1 60); do
  if kcadm_run config credentials \
      --server "$server" \
      --realm master \
      --user "$IAM_ADMIN_USERNAME" \
      --password "$IAM_ADMIN_PASSWORD" >/dev/null 2>&1 && \
     kcadm_run get "realms/$realm" >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 2
done

if [[ "$ready" != true ]]; then
  echo "Keycloak realm $realm was not ready for reconciliation" >&2
  exit 1
fi

require_own_authentication
if [[ "$verify_email" == true ]]; then require_mail_settings; fi

# Every refresh token works once, for every client in the realm (ADR 022 section
# 3.5). Peers may renew sign-ins only while this holds, so it has no off switch.
kcadm_run update "realms/$realm" \
  -s "displayName=$display_name" \
  -s "displayNameHtml=$display_name" \
  -s "loginTheme=$login_theme" \
  -s emailTheme=accesslobby \
  -s "registrationAllowed=$registration" \
  -s "verifyEmail=$verify_email" \
  -s "resetPasswordAllowed=$reset_password" \
  -s loginWithEmailAllowed=true \
  -s duplicateEmailsAllowed=false \
  -s bruteForceProtected=true \
  -s "passwordPolicy=\"$password_policy\"" \
  -s eventsEnabled=true \
  -s "eventsExpiration=$events_expiration" \
  -s adminEventsEnabled=true \
  -s adminEventsDetailsEnabled=false \
  -s "attributes.\"actionTokenGeneratedByUserLifespan.verify-email\"=$verify_link_lifespan" \
  -s "accessTokenLifespan=$access_token_lifespan" \
  -s revokeRefreshToken=true \
  -s refreshTokenMaxReuse=0 \
  -s rememberMe=true \
  -s "ssoSessionIdleTimeoutRememberMe=$remembered_session" \
  -s "ssoSessionMaxLifespanRememberMe=$remembered_session" >/dev/null

settings=$(kcadm_run get "realms/$realm" \
  --fields realm,displayName,displayNameHtml,loginTheme,emailTheme,registrationAllowed,verifyEmail,resetPasswordAllowed,loginWithEmailAllowed,duplicateEmailsAllowed,bruteForceProtected,passwordPolicy,eventsEnabled,eventsExpiration,adminEventsEnabled,adminEventsDetailsEnabled,accessTokenLifespan,revokeRefreshToken,refreshTokenMaxReuse,rememberMe,ssoSessionIdleTimeoutRememberMe,ssoSessionMaxLifespanRememberMe)

expect_boolean() {
  local key="$1" expected="$2"
  if ! grep -Eq "\"${key}\"[[:space:]]*:[[:space:]]*${expected}[[:space:]]*,?[[:space:]]*$" <<<"$settings"; then
    echo "Realm reconciliation mismatch for ${key}; expected ${expected}" >&2
    echo "$settings" >&2
    exit 1
  fi
}

expect_integer() {
  local key="$1" expected="$2"
  if ! grep -Eq "\"${key}\"[[:space:]]*:[[:space:]]*${expected}[[:space:]]*,?[[:space:]]*$" <<<"$settings"; then
    echo "Realm reconciliation mismatch for ${key}; expected ${expected}" >&2
    echo "$settings" >&2
    exit 1
  fi
}

expect_string() {
  local key="$1" expected="$2"
  if ! grep -Fq "\"${key}\" : \"${expected}\"" <<<"$settings" && \
     ! grep -Fq "\"${key}\": \"${expected}\"" <<<"$settings"; then
    echo "Realm reconciliation mismatch for ${key}; expected ${expected}" >&2
    echo "$settings" >&2
    exit 1
  fi
}

expect_string displayName "$display_name"
expect_string displayNameHtml "$display_name"
expect_string loginTheme "$login_theme"
expect_string emailTheme accesslobby
expect_boolean registrationAllowed "$registration"
expect_boolean verifyEmail "$verify_email"
expect_boolean resetPasswordAllowed "$reset_password"
expect_boolean loginWithEmailAllowed true
expect_boolean duplicateEmailsAllowed false
expect_boolean bruteForceProtected true
expect_string passwordPolicy "$password_policy"
expect_boolean eventsEnabled true
expect_integer eventsExpiration "$events_expiration"
expect_boolean adminEventsEnabled true
expect_boolean adminEventsDetailsEnabled false
expect_integer accessTokenLifespan "$access_token_lifespan"
expect_boolean revokeRefreshToken true
expect_integer refreshTokenMaxReuse 0
expect_boolean rememberMe true
expect_integer ssoSessionIdleTimeoutRememberMe "$remembered_session"
expect_integer ssoSessionMaxLifespanRememberMe "$remembered_session"
require_verify_link_lifespan
require_own_authentication

# The registration flow's built-in "Terms and conditions" step. Only its
# requirement changes; its priority is sent back unchanged because the engine
# treats a missing priority as 0 and would reorder the form.
terms_step_requirement() {
  local rows line id="" provider="" requirement="" priority=""
  if ! rows=$(kcadm_run get authentication/flows/registration/executions -r "$realm" 2>/dev/null); then
    echo 'Could not read the registration flow' >&2
    exit 1
  fi
  terms_id="" terms_requirement="" terms_priority=""
  while IFS= read -r line; do
    if [[ "$line" =~ \"id\"[[:space:]]*:[[:space:]]*\"([A-Za-z0-9-]+)\" ]]; then id="${BASH_REMATCH[1]}"; fi
    if [[ "$line" =~ \"providerId\"[[:space:]]*:[[:space:]]*\"([A-Za-z0-9-]+)\" ]]; then provider="${BASH_REMATCH[1]}"; fi
    if [[ "$line" =~ \"requirement\"[[:space:]]*:[[:space:]]*\"([A-Z_]+)\" ]]; then requirement="${BASH_REMATCH[1]}"; fi
    if [[ "$line" =~ \"priority\"[[:space:]]*:[[:space:]]*([0-9]+) ]]; then priority="${BASH_REMATCH[1]}"; fi
    if [[ "$line" == *'}'* ]]; then
      if [[ "$provider" == registration-terms-and-conditions ]]; then
        terms_id="$id" terms_requirement="$requirement" terms_priority="$priority"
      fi
      id="" provider="" requirement="" priority=""
    fi
  done <<<"$rows"
}

reconcile_terms_step() {
  local wanted=DISABLED
  [[ "$terms_required" == true ]] && wanted=REQUIRED
  terms_step_requirement
  if [[ -z "$terms_id" ]]; then
    if [[ "$wanted" == REQUIRED ]]; then
      echo 'IAM_TERMS_ACCEPTANCE_REQUIRED=true but the registration flow has no Terms and conditions step' >&2
      exit 1
    fi
    return 0
  fi
  if [[ "$terms_requirement" != "$wanted" ]]; then
    if [[ -z "$terms_priority" || -z "$terms_requirement" ]]; then
      echo 'The registration Terms and conditions step could not be read completely' >&2
      exit 1
    fi
    kcadm_run update authentication/flows/registration/executions -r "$realm" \
      -b "{\"id\":\"$terms_id\",\"requirement\":\"$wanted\",\"priority\":$terms_priority}" >/dev/null
    terms_step_requirement
    if [[ "$terms_requirement" != "$wanted" ]]; then
      echo "Realm reconciliation mismatch for the Terms and conditions step; expected $wanted" >&2
      exit 1
    fi
  fi
}

reconcile_terms_step

# A changed email takes effect only after the new address is confirmed (EML-002).
# Without this step the account page saves a new address at once as unverified:
# apps then refuse the person, and a mistyped address locks them out. The step
# also needs a recent password. It has no off switch. "verifyEmail" here is the
# step's own "Force Email Verification", for realms without IAM_VERIFY_EMAIL.
require_confirmed_email_changes() {
  local action=authentication/required-actions/UPDATE_EMAIL document
  if ! kcadm_run update "$action" -r "$realm" -s enabled=true -s defaultAction=false \
      -s 'config.verifyEmail=true' >/dev/null 2>&1 ||
     ! document=$(kcadm_run get "$action" -r "$realm" 2>/dev/null) ||
     ! grep -Eq '"enabled"[[:space:]]*:[[:space:]]*true' <<<"$document" ||
     ! grep -Eq '"defaultAction"[[:space:]]*:[[:space:]]*false' <<<"$document" ||
     ! grep -Eq '"verifyEmail"[[:space:]]*:[[:space:]]*"true"' <<<"$document"; then
    echo 'Realm reconciliation mismatch for confirmed email changes; expected the UPDATE_EMAIL step to be on' >&2
    exit 1
  fi
}

require_confirmed_email_changes

# Connected apps only sign people in (SCO-001). Every client that signs people in
# gets tokens limited to its own roles, except the AccessLobby website and the
# engine's own clients. New apps are registered this way; this brings existing
# ones into line. Service-only clients are left alone.
read_wide_apps() {
  local rows line id="" client="" flow="" scope=""
  if ! rows=$(kcadm_run get clients -r "$realm" --fields id,clientId,standardFlowEnabled,fullScopeAllowed 2>/dev/null); then
    echo 'Could not read the registered apps' >&2
    exit 1
  fi
  wide_apps=()
  while IFS= read -r line; do
    if [[ "$line" =~ \"id\"[[:space:]]*:[[:space:]]*\"([A-Za-z0-9-]+)\" ]]; then id="${BASH_REMATCH[1]}"; fi
    if [[ "$line" =~ \"clientId\"[[:space:]]*:[[:space:]]*\"([^\"]+)\" ]]; then client="${BASH_REMATCH[1]}"; fi
    if [[ "$line" =~ \"standardFlowEnabled\"[[:space:]]*:[[:space:]]*(true|false) ]]; then flow="${BASH_REMATCH[1]}"; fi
    if [[ "$line" =~ \"fullScopeAllowed\"[[:space:]]*:[[:space:]]*(true|false) ]]; then scope="${BASH_REMATCH[1]}"; fi
    if [[ "$line" == *'}'* ]]; then
      case "$client" in
        accesslobby-web|accesslobby-api|account|account-console|admin-cli|broker|realm-management|security-admin-console) ;;
        *) if [[ -n "$id" && "$flow" == true && "$scope" != false ]]; then wide_apps+=("$id"); fi ;;
      esac
      id="" client="" flow="" scope=""
    fi
  done <<<"$rows"
}

limit_app_tokens() {
  local app
  read_wide_apps
  limited_apps=${#wide_apps[@]}
  if (( limited_apps == 0 )); then return 0; fi
  for app in "${wide_apps[@]}"; do
    kcadm_run update "clients/$app" -r "$realm" -s fullScopeAllowed=false >/dev/null
  done
  read_wide_apps
  if (( ${#wide_apps[@]} > 0 )); then
    echo 'Realm reconciliation mismatch for app token limits; expected every connected app to be limited' >&2
    exit 1
  fi
}

limit_app_tokens

# Email templates cannot see the app's name, so store each registered name in the
# realm's message texts, which they can read (ADR 029). Names come from reviewed
# registrations. Only names without quotes, braces, angle brackets or escapes are
# stored; any other app gets the neutral AccessLobby wording. Wording must never
# block a deployment, so a failure only warns.
sync_app_names() {
  local rows line id="" name="" body="" count=0
  local id_pattern='"clientId"[[:space:]]*:[[:space:]]*"([A-Za-z0-9._-]+)"'
  local name_pattern='"name"[[:space:]]*:[[:space:]]*"([^"\\{}<>]{2,120})"'
  if ! rows=$(kcadm_run get clients -r "$realm" --fields clientId,name 2>/dev/null); then
    echo 'Warning: app names for emails were not updated' >&2
    return 0
  fi
  while IFS= read -r line; do
    if [[ "$line" =~ $id_pattern ]]; then id="${BASH_REMATCH[1]}"; fi
    if [[ "$line" =~ $name_pattern ]]; then name="${BASH_REMATCH[1]}"; fi
    if [[ "$line" == *'}'* ]]; then
      if [[ -n "$id" && -n "$name" && "$name" != "$id" && "$id" != accesslobby-web && "$id" != accesslobby-api && "$id" != accesslobby-activation-worker ]]; then
        # Message texts use an apostrophe as an escape; double it to keep it.
        body+="${body:+,}\"accesslobbyApp.$id\":\"${name//\'/\'\'}\""
        count=$((count + 1))
      fi
      id="" name=""
    fi
  done <<<"$rows"
  if [[ -n "$body" ]] && ! kcadm_run create localization/en -r "$realm" -b "{$body}" >/dev/null 2>&1; then
    echo 'Warning: app names for emails were not updated' >&2
    return 0
  fi
  echo "App names available to emails: $count"
}

sync_app_names

# ADR 034: the private activation worker's own service account. It may manage
# clients and the realm configuration that client protocol mappers need, in this
# realm only, and nothing else; it is never a master-realm administrator. Its
# secret comes only from ACTIVATION_WORKER_CLIENT_SECRET, given to this job and
# the worker. With no secret the account is switched off, so removing the
# secret in Dokploy and redeploying revokes it.
worker_client=accesslobby-activation-worker
worker_roles=(manage-clients manage-realm query-clients view-clients)
worker_secret="${ACTIVATION_WORKER_CLIENT_SECRET:-}"

json_id() {
  local pattern='"id"[[:space:]]*:[[:space:]]*"([A-Za-z0-9-]+)"'
  if [[ "$1" =~ $pattern ]]; then printf '%s' "${BASH_REMATCH[1]}"; fi
}

# The internal ID of the client whose clientId is exactly $1, or nothing.
# Fails when the client list cannot be read.
client_uuid() {
  local rows line id="" client=""
  rows=$(kcadm_run get clients -r "$realm" -q "clientId=$1" --fields id,clientId 2>/dev/null) || return 1
  while IFS= read -r line; do
    if [[ "$line" =~ \"id\"[[:space:]]*:[[:space:]]*\"([A-Za-z0-9-]+)\" ]]; then id="${BASH_REMATCH[1]}"; fi
    if [[ "$line" =~ \"clientId\"[[:space:]]*:[[:space:]]*\"([^\"]+)\" ]]; then client="${BASH_REMATCH[1]}"; fi
    if [[ "$line" == *'}'* ]]; then
      if [[ "$client" == "$1" && -n "$id" ]]; then printf '%s' "$id"; return 0; fi
      id="" client=""
    fi
  done <<<"$rows"
}

reconcile_activation_worker() {
  local client_id management account role roles_json="" assigned name representation
  if [[ -n "$worker_secret" && ! "$worker_secret" =~ ^[A-Za-z0-9._~-]{32,256}$ ]]; then
    echo 'ACTIVATION_WORKER_CLIENT_SECRET must be 32 to 256 URL-safe characters' >&2
    exit 2
  fi
  if ! client_id=$(client_uuid "$worker_client"); then
    echo 'Could not read the activation worker account' >&2
    exit 1
  fi
  if [[ -z "$worker_secret" ]]; then
    if [[ -n "$client_id" ]]; then
      kcadm_run update "clients/$client_id" -r "$realm" -s enabled=false >/dev/null
      echo 'Activation worker account: off (no secret set)'
    else
      echo 'Activation worker account: not set up (no secret set)'
    fi
    return 0
  fi
  representation="$kcadm_config_dir/worker-client.json"
  # Written only inside this job's private directory (umask 077), never echoed.
  printf '{"clientId":"%s","name":"AccessLobby activation worker","enabled":true,"protocol":"openid-connect","publicClient":false,"clientAuthenticatorType":"client-secret","secret":"%s","serviceAccountsEnabled":true,"standardFlowEnabled":false,"implicitFlowEnabled":false,"directAccessGrantsEnabled":false,"fullScopeAllowed":false,"defaultClientScopes":["roles","kc-admin-api"],"optionalClientScopes":[],"attributes":{"access.token.lifespan":"120","use.refresh.tokens":"false","client_credentials.use_refresh_token":"false"}}' \
    "$worker_client" "$worker_secret" >"$representation"
  if [[ -z "$client_id" ]]; then
    kcadm_run create clients -r "$realm" -f "$representation" >/dev/null
    client_id=$(client_uuid "$worker_client")
  else
    kcadm_run update "clients/$client_id" -r "$realm" -f "$representation" >/dev/null
  fi
  rm -f -- "$representation"
  if [[ -z "$client_id" ]]; then
    echo 'Activation worker account was not created' >&2
    exit 1
  fi
  management=$(client_uuid realm-management)
  account=$(json_id "$(kcadm_run get "clients/$client_id/service-account-user" -r "$realm" --fields id)")
  if [[ -z "$management" || -z "$account" ]]; then
    echo 'Could not read the activation worker service account' >&2
    exit 1
  fi
  for role in "${worker_roles[@]}"; do
    roles_json+="${roles_json:+,}$(kcadm_run get "clients/$management/roles/$role" -r "$realm")"
  done
  kcadm_run create "users/$account/role-mappings/clients/$management" -r "$realm" -b "[$roles_json]" >/dev/null
  kcadm_run create "clients/$client_id/scope-mappings/clients/$management" -r "$realm" -b "[$roles_json]" >/dev/null
  # Exactly these realm-management roles: anything else added by hand is removed.
  assigned=$(kcadm_run get "users/$account/role-mappings/clients/$management" -r "$realm" --fields name)
  while IFS= read -r name; do
    if [[ "$name" =~ \"name\"[[:space:]]*:[[:space:]]*\"([a-z-]+)\" ]]; then
      case " ${worker_roles[*]} " in
        *" ${BASH_REMATCH[1]} "*) ;;
        *) kcadm_run remove-roles -r "$realm" --uid "$account" --cclientid realm-management --rolename "${BASH_REMATCH[1]}" >/dev/null ;;
      esac
    fi
  done <<<"$assigned"
  assigned=$(kcadm_run get "users/$account/role-mappings/clients/$management" -r "$realm" --fields name)
  for role in "${worker_roles[@]}"; do
    if ! grep -Eq "\"name\"[[:space:]]*:[[:space:]]*\"$role\"" <<<"$assigned"; then
      echo "Realm reconciliation mismatch for the activation worker; missing $role" >&2
      exit 1
    fi
  done
  if (( $(grep -Ec '"name"' <<<"$assigned") != ${#worker_roles[@]} )); then
    echo 'Realm reconciliation mismatch for the activation worker; unexpected roles remain' >&2
    exit 1
  fi
  echo 'Activation worker account: on'
}

reconcile_activation_worker

echo "Realm reconciled: theme=$login_theme registration=$registration verify_email=$verify_email reset_password=$reset_password access_token_lifespan=$access_token_lifespan refresh_token_rotation=true remembered_session=$remembered_session terms_required=$terms_required confirmed_email_changes=true app_tokens=limited apps_changed=$limited_apps password_policy=set events_days=$((events_expiration / 86400)) admin_events=true"
