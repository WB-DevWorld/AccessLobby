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

# Every refresh token works once, for every client in the realm (ADR 022 section
# 3.5). Peers may renew sign-ins only while this holds, so it has no off switch.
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
  -s revokeRefreshToken=true \
  -s refreshTokenMaxReuse=0 >/dev/null

settings=$(kcadm_run get "realms/$realm" \
  --fields realm,displayName,displayNameHtml,loginTheme,registrationAllowed,verifyEmail,resetPasswordAllowed,loginWithEmailAllowed,duplicateEmailsAllowed,bruteForceProtected,accessTokenLifespan,revokeRefreshToken,refreshTokenMaxReuse)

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
expect_boolean revokeRefreshToken true
expect_integer refreshTokenMaxReuse 0
require_own_authentication

echo "Realm reconciled: theme=$login_theme registration=$registration verify_email=$verify_email reset_password=$reset_password access_token_lifespan=$access_token_lifespan refresh_token_rotation=true"
