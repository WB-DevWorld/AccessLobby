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
public_origin="${IAM_PUBLIC_ORIGIN:-}"
# Optional two-step sign-in and passkeys. "false" is the operator's rollback:
# it rebinds the engine's built-in browser flow and turns passkey sign-in off.
sign_in_methods="${IAM_OPTIONAL_SIGN_IN_METHODS:-true}"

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
validate_boolean IAM_OPTIONAL_SIGN_IN_METHODS "$sign_in_methods"
validate_nonempty IAM_LOGIN_THEME "$login_theme"
validate_nonempty IAM_DISPLAY_NAME "$display_name"
validate_lifespan IAM_ACCESS_TOKEN_LIFESPAN "$access_token_lifespan"

# WebAuthn relying-party ID: the issuer's host name, never a path, port or IP
# address. Without IAM_PUBLIC_ORIGIN the engine derives it from its configured
# public host name (empty policy value), which is the same issuer host.
webauthn_rp_id=""
if [[ -n "$public_origin" ]]; then
  origin_lower="${public_origin,,}"
  host_pattern='^https://(([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?)(:[0-9]{1,5})?/?$'
  if [[ "$origin_lower" =~ $host_pattern ]]; then
    webauthn_rp_id="${BASH_REMATCH[1]}"
  elif [[ "$origin_lower" =~ ^http://localhost(:[0-9]{1,5})?/?$ ]]; then
    webauthn_rp_id=localhost
  else
    echo "IAM_PUBLIC_ORIGIN must be the issuer's HTTPS origin (or http://localhost for local development)" >&2
    exit 2
  fi
fi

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

# Optional two-step sign-in and passkeys (owner decision, 12 December 2026).
# Nobody is required to set either up. The owned browser flow asks for a second
# step only from a person who configured one (Condition - user configured), and
# skips it after a passkey sign-in (Condition - credential). Password sign-in
# stays available to everyone. The built-in "browser" flow is never edited:
# Keycloak does not migrate it for existing realms, so its shape varies by age.
flow_alias=accesslobby-browser
builtin_flow_alias=browser
wanted_binding="$flow_alias"
[[ "$sign_in_methods" == true ]] || wanted_binding="$builtin_flow_alias"
forms_alias=accesslobby-browser-forms
second_step_alias=accesslobby-browser-second-step
passkey_condition_alias=accesslobby-passkey-skips-second-step
expected_flow_shape='ALTERNATIVE,auth-cookie,0,0
ALTERNATIVE,flow:accesslobby-browser-forms,0,1
REQUIRED,auth-username-password-form,1,0
CONDITIONAL,flow:accesslobby-browser-second-step,1,1
REQUIRED,conditional-user-configured,2,0
REQUIRED,conditional-credential,2,1
ALTERNATIVE,auth-otp-form,2,2
ALTERNATIVE,webauthn-authenticator,2,3
ALTERNATIVE,auth-recovery-authn-code-form,2,4'
# Application-initiated actions offered on the AccessLobby security page.
# Enabled for self-service, never default actions for new accounts.
optional_actions=(CONFIGURE_TOTP UPDATE_PASSWORD webauthn-register webauthn-register-passwordless CONFIGURE_RECOVERY_AUTHN_CODES delete_credential)

sign_in_failure() {
  echo "Sign-in methods reconciliation refused: $1" >&2
  exit 1
}

# Normalized "requirement,provider,level,index" rows; sub-flows are flow:ALIAS.
owned_flow_shape() {
  local rows requirement provider level index subflow name
  rows=$(kcadm_run get "authentication/flows/$flow_alias/executions" -r "$realm" \
    --format csv --noquotes --fields requirement,providerId,level,index,authenticationFlow,displayName) || return 1
  while IFS=, read -r requirement provider level index subflow name; do
    [[ -z "$requirement$provider$level$index" ]] && continue
    [[ "$subflow" == true ]] && provider="flow:$name"
    printf '%s,%s,%s,%s\n' "$requirement" "$provider" "$level" "$index"
  done <<<"$rows"
}

owned_flow_id() {
  local rows id alias
  rows=$(kcadm_run get authentication/flows -r "$realm" --format csv --noquotes --fields id,alias) ||
    sign_in_failure 'authentication flows are unavailable'
  while IFS=, read -r id alias; do
    if [[ "$alias" == "$flow_alias" ]]; then printf '%s' "$id"; return 0; fi
  done <<<"$rows"
  return 0
}

passkey_condition_configured() {
  local rows provider config details
  rows=$(kcadm_run get "authentication/flows/$second_step_alias/executions" -r "$realm" \
    --format csv --noquotes --fields providerId,authenticationConfig) || return 1
  while IFS=, read -r provider config; do
    [[ "$provider" == conditional-credential && -n "$config" ]] || continue
    details=$(kcadm_run get "authentication/config/$config" -r "$realm") || return 1
    grep -Eq "\"alias\"[[:space:]]*:[[:space:]]*\"$passkey_condition_alias\"" <<<"$details" &&
      grep -Eq '"credentials"[[:space:]]*:[[:space:]]*"webauthn-passwordless"' <<<"$details" &&
      grep -Eq '"included"[[:space:]]*:[[:space:]]*"false"' <<<"$details"
    return
  done <<<"$rows"
  return 1
}

owned_flow_matches() {
  local shape
  shape=$(owned_flow_shape) || return 1
  [[ "$shape" == "$expected_flow_shape" ]] && passkey_condition_configured
}

add_execution() {
  kcadm_run create "authentication/flows/$1/executions/execution" -r "$realm" -i \
    -b "{\"provider\":\"$2\",\"priority\":$3}"
}

add_subflow() {
  kcadm_run create "authentication/flows/$1/executions/flow" -r "$realm" -i \
    -b "{\"alias\":\"$2\",\"type\":\"basic-flow\",\"priority\":$3,\"description\":\"$4\"}" >/dev/null
}

# New executions start DISABLED. Set each requirement while keeping its
# priority: the update endpoint also writes the supplied priority.
apply_flow_requirements() {
  local rows id requirement provider level index priority subflow name key wanted
  declare -A expected=()
  while IFS=, read -r requirement provider level index; do
    expected["$provider,$level,$index"]="$requirement"
  done <<<"$expected_flow_shape"
  rows=$(kcadm_run get "authentication/flows/$flow_alias/executions" -r "$realm" \
    --format csv --noquotes --fields id,requirement,providerId,level,index,priority,authenticationFlow,displayName) ||
    sign_in_failure 'new sign-in flow could not be read'
  while IFS=, read -r id requirement provider level index priority subflow name; do
    [[ -z "$id" ]] && continue
    [[ "$subflow" == true ]] && provider="flow:$name"
    key="$provider,$level,$index"
    wanted="${expected[$key]:-}"
    [[ -n "$wanted" ]] || sign_in_failure "unexpected execution in the new sign-in flow"
    [[ "$priority" =~ ^[0-9]+$ ]] || sign_in_failure 'execution priority is unreadable'
    if [[ "$requirement" != "$wanted" ]]; then
      kcadm_run update "authentication/flows/$flow_alias/executions" -r "$realm" \
        -b "{\"id\":\"$id\",\"requirement\":\"$wanted\",\"priority\":$priority}" >/dev/null
    fi
  done <<<"$rows"
}

create_owned_browser_flow() {
  local condition
  kcadm_run create authentication/flows -r "$realm" -s "alias=$flow_alias" -s providerId=basic-flow \
    -s topLevel=true -s builtIn=false \
    -s 'description=AccessLobby sign-in: password or passkey, then a second step only for people who set one up' >/dev/null
  add_execution "$flow_alias" auth-cookie 10 >/dev/null
  add_subflow "$flow_alias" "$forms_alias" 20 'Password or passkey sign-in'
  add_execution "$forms_alias" auth-username-password-form 10 >/dev/null
  add_subflow "$forms_alias" "$second_step_alias" 20 'Optional second step for people who set one up'
  add_execution "$second_step_alias" conditional-user-configured 10 >/dev/null
  condition=$(add_execution "$second_step_alias" conditional-credential 20)
  [[ "$condition" =~ ^[A-Za-z0-9-]+$ ]] || sign_in_failure 'passkey condition was not created'
  kcadm_run create "authentication/executions/$condition/config" -r "$realm" \
    -b "{\"alias\":\"$passkey_condition_alias\",\"config\":{\"credentials\":\"webauthn-passwordless\",\"included\":\"false\"}}" >/dev/null
  add_execution "$second_step_alias" auth-otp-form 30 >/dev/null
  add_execution "$second_step_alias" webauthn-authenticator 40 >/dev/null
  add_execution "$second_step_alias" auth-recovery-authn-code-form 50 >/dev/null
  apply_flow_requirements
}

current_browser_binding() {
  local current
  current=$(kcadm_run get "realms/$realm" --fields browserFlow) || sign_in_failure 'realm binding is unavailable'
  if [[ "$current" =~ \"browserFlow\"[[:space:]]*:[[:space:]]*\"([^\"]*)\" ]]; then
    printf '%s' "${BASH_REMATCH[1]}"
  fi
}

ensure_required_actions() {
  local rows alias enabled default_action
  declare -A state=()
  rows=$(kcadm_run get authentication/required-actions -r "$realm" --format csv --noquotes \
    --fields alias,enabled,defaultAction) || sign_in_failure 'required actions are unavailable'
  while IFS=, read -r alias enabled default_action; do
    [[ -n "$alias" ]] && state["$alias"]="$enabled,$default_action"
  done <<<"$rows"
  for alias in "${optional_actions[@]}"; do
    if [[ -z "${state[$alias]:-}" ]]; then
      # Older realms may predate an action; register the engine's provider.
      kcadm_run create authentication/register-required-action -r "$realm" \
        -s "providerId=$alias" -s "name=$alias" >/dev/null
    fi
    if [[ "${state[$alias]:-}" != 'true,false' ]]; then
      kcadm_run update "authentication/required-actions/$alias" -r "$realm" \
        -s enabled=true -s defaultAction=false >/dev/null
    fi
  done
}

# Only switch between the owned flow and the engine's built-in flow. Any other
# binding is someone else's reviewed choice: refuse before any write.
require_supported_browser_binding() {
  local binding
  binding=$(current_browser_binding)
  case "$binding" in
    "$flow_alias"|"$builtin_flow_alias") printf '%s' "$binding" ;;
    *) sign_in_failure 'the realm uses a different browser flow; review the binding before changing it' ;;
  esac
}

ensure_sign_in_methods() {
  local id binding
  binding=$(require_supported_browser_binding)
  ensure_required_actions
  if [[ "$sign_in_methods" != true ]]; then
    # Rollback keeps the owned flow for later review; it only stops using it.
    [[ "$binding" == "$builtin_flow_alias" ]] ||
      kcadm_run update "realms/$realm" -s "browserFlow=$builtin_flow_alias" >/dev/null
    return 0
  fi
  id=$(owned_flow_id)
  if [[ -n "$id" ]] && ! owned_flow_matches; then
    # A partial earlier run can leave an unbound owned flow. Rebuild only that.
    # A bound flow that drifted is never rewritten during a deploy.
    [[ "$binding" != "$flow_alias" ]] ||
      sign_in_failure "the bound $flow_alias flow differs from the reviewed shape; inspect it privately"
    kcadm_run delete "authentication/flows/$id" -r "$realm" >/dev/null ||
      sign_in_failure "the unbound $flow_alias flow could not be replaced"
    id=''
  fi
  [[ -n "$id" ]] || create_owned_browser_flow
  owned_flow_matches || sign_in_failure "the $flow_alias flow does not match the reviewed shape"
  [[ "$binding" == "$flow_alias" ]] ||
    kcadm_run update "realms/$realm" -s "browserFlow=$flow_alias" >/dev/null
}

verify_sign_in_methods() {
  local rows alias
  if [[ "$sign_in_methods" == true ]]; then
    owned_flow_matches || sign_in_failure "the $flow_alias flow does not match the reviewed shape"
  fi
  rows=$(kcadm_run get authentication/required-actions -r "$realm" --format csv --noquotes \
    --fields alias,enabled,defaultAction) || sign_in_failure 'required actions are unavailable'
  for alias in "${optional_actions[@]}"; do
    grep -Fxq "$alias,true,false" <<<"$rows" ||
      sign_in_failure "required action $alias must be enabled and not a default action"
  done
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
require_supported_browser_binding >/dev/null

kcadm_run update "realms/$realm" \
  -s "displayName=$display_name" \
  -s "displayNameHtml=$display_name" \
  -s "loginTheme=$login_theme" \
  -s "registrationAllowed=$registration" \
  -s "verifyEmail=$verify_email" \
  -s "resetPasswordAllowed=$reset_password" \
  -s loginWithEmailAllowed=true \
  -s duplicateEmailsAllowed=false \
  -s bruteForceProtected=true \
  -s "accessTokenLifespan=$access_token_lifespan" \
  -s otpPolicyType=totp \
  -s otpPolicyAlgorithm=HmacSHA1 \
  -s otpPolicyDigits=6 \
  -s otpPolicyPeriod=30 \
  -s otpPolicyLookAheadWindow=1 \
  -s otpPolicyCodeReusable=false \
  -s "webAuthnPolicyRpEntityName=$display_name" \
  -s "webAuthnPolicyRpId=$webauthn_rp_id" \
  -s "webAuthnPolicyPasswordlessRpEntityName=$display_name" \
  -s "webAuthnPolicyPasswordlessRpId=$webauthn_rp_id" \
  -s webAuthnPolicyPasswordlessUserVerificationRequirement=required \
  -s webAuthnPolicyPasswordlessResidentKey=required \
  -s "webAuthnPolicyPasswordlessPasskeysEnabled=$sign_in_methods" \
  -s webAuthnPolicyPasswordlessMediation=conditional >/dev/null

ensure_sign_in_methods

settings=$(kcadm_run get "realms/$realm" \
  --fields realm,displayName,displayNameHtml,loginTheme,registrationAllowed,verifyEmail,resetPasswordAllowed,loginWithEmailAllowed,duplicateEmailsAllowed,bruteForceProtected,accessTokenLifespan,browserFlow,otpPolicyType,otpPolicyAlgorithm,otpPolicyDigits,otpPolicyPeriod,otpPolicyLookAheadWindow,otpPolicyCodeReusable,webAuthnPolicyRpEntityName,webAuthnPolicyRpId,webAuthnPolicyPasswordlessRpEntityName,webAuthnPolicyPasswordlessRpId,webAuthnPolicyPasswordlessUserVerificationRequirement,webAuthnPolicyPasswordlessResidentKey,webAuthnPolicyPasswordlessPasskeysEnabled,webAuthnPolicyPasswordlessMediation)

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
expect_boolean registrationAllowed "$registration"
expect_boolean verifyEmail "$verify_email"
expect_boolean resetPasswordAllowed "$reset_password"
expect_boolean loginWithEmailAllowed true
expect_boolean duplicateEmailsAllowed false
expect_boolean bruteForceProtected true
expect_integer accessTokenLifespan "$access_token_lifespan"
expect_string browserFlow "$wanted_binding"
expect_string otpPolicyType totp
expect_string otpPolicyAlgorithm HmacSHA1
expect_integer otpPolicyDigits 6
expect_integer otpPolicyPeriod 30
expect_integer otpPolicyLookAheadWindow 1
expect_boolean otpPolicyCodeReusable false
expect_string webAuthnPolicyRpEntityName "$display_name"
expect_string webAuthnPolicyRpId "$webauthn_rp_id"
expect_string webAuthnPolicyPasswordlessRpEntityName "$display_name"
expect_string webAuthnPolicyPasswordlessRpId "$webauthn_rp_id"
expect_string webAuthnPolicyPasswordlessUserVerificationRequirement required
expect_string webAuthnPolicyPasswordlessResidentKey required
expect_boolean webAuthnPolicyPasswordlessPasskeysEnabled "$sign_in_methods"
expect_string webAuthnPolicyPasswordlessMediation conditional
verify_sign_in_methods
require_own_authentication

echo "Realm reconciled: theme=$login_theme registration=$registration verify_email=$verify_email reset_password=$reset_password access_token_lifespan=$access_token_lifespan sign_in_flow=$wanted_binding optional_sign_in_methods=$sign_in_methods"
