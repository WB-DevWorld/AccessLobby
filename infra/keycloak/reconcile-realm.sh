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
# How long a person may take over one setup step, such as scanning an
# authenticator app's QR code (MFA-002). The engine's 5 minutes was too short:
# the step then starts again with a new QR code. 1800 is also the engine's limit
# for a whole sign-in, so a longer value has no effect. Keep equal to
# realm.template.json.
setup_step_lifespan=1800
# Rules for every new or changed password (A3 in the 13 December launch review).
# Existing passwords keep working; the rules apply when one is set. Keep equal to
# realm.template.json and to the hint in the login theme's messages.
# maxAuthAge(0): changing a password always asks for the current one first.
# The list is in the image (infra/keycloak/Dockerfile). Keycloak does not start when
# the rules name a list its image lacks: before going back to a release older than
# the list, set the rules without it.
password_policy='length(12) and maxLength(128) and notUsername and notEmail and maxAuthAge(0) and passwordBlacklist(common-passwords.txt)'
# Sign-in events are kept 90 days and administrator changes are recorded, without
# their full request bodies and for one year, for investigations. Keep equal to
# realm.template.json. Keycloak removes older ones by itself.
events_expiration=7776000
admin_events_expiration=31536000
public_origin="${IAM_PUBLIC_ORIGIN:-}"
# Optional two-step sign-in and passkeys. "false" is the operator's rollback:
# it rebinds the engine's built-in browser flow and turns passkey sign-in off.
sign_in_methods="${IAM_OPTIONAL_SIGN_IN_METHODS:-true}"
# Sign-in checks (SIC-001), both off unless the environment switches them on:
# an email code on a browser AccessLobby has not seen for an account without a
# second step, and a compulsory second step after 90 days or 200 password sign-ins.
new_browser_code="${IAM_NEW_BROWSER_EMAIL_CODE:-false}"
second_step_required="${IAM_SECOND_STEP_REQUIRED:-false}"
# The accounts of the automatic sign-in checks, comma-separated usernames. They get
# the role that skips both checks. Never printed: the log is public.
sign_in_check_accounts="${IAM_SIGN_IN_CHECK_ACCOUNTS:-}"
# Operators confirm an authenticator code before the operator console (MFA-001).
# The API enforces it with the same variable; this script gives the website the
# sign-in steps that can satisfy it, so the two are always switched together.
operator_mfa="${OPERATOR_MFA_REQUIRED:-false}"

# Large companies whose staff may sign in through the company's own system
# (SSO-001). Empty means none, which is the default everywhere. Setting an entry
# is the owner's approval of that company: the last field names it. Entries are
# separated by ";", fields by "|":
#   short-name|Company name|issuer|client ID|client secret|email domains|approval
# Example: acme|Acme Ltd|https://login.acme.example/tenant|1234|secret|acme.example,acme.test|OWNER-12
company_providers="${COMPANY_SIGN_IN_PROVIDERS:-}"
# Sign-in for outside companies' apps (EXT-003). Only "true" gives that service
# its client in this realm; anything else switches an existing one off.
outside_apps="${OUTSIDE_APPS_ENABLED:-false}"
outside_origin="${OUTSIDE_SIGN_IN_ORIGIN:-}"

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
validate_boolean IAM_OPTIONAL_SIGN_IN_METHODS "$sign_in_methods"
validate_boolean IAM_NEW_BROWSER_EMAIL_CODE "$new_browser_code"
validate_boolean IAM_SECOND_STEP_REQUIRED "$second_step_required"
if [[ -n "$sign_in_check_accounts" && ! "$sign_in_check_accounts" =~ ^[A-Za-z0-9._%+@-]+(,[A-Za-z0-9._%+@-]+)*$ ]]; then
  echo 'IAM_SIGN_IN_CHECK_ACCOUNTS must be usernames separated by commas' >&2
  exit 2
fi
validate_boolean OPERATOR_MFA_REQUIRED "$operator_mfa"
validate_boolean OUTSIDE_APPS_ENABLED "$outside_apps"
if [[ "$outside_apps" == true && ! "$outside_origin" =~ ^(https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?|http://127\.0\.0\.1:[0-9]{1,5})$ ]]; then
  echo 'OUTSIDE_APPS_ENABLED=true requires OUTSIDE_SIGN_IN_ORIGIN: an https address with nothing after the name' >&2
  exit 2
fi
validate_nonempty IAM_LOGIN_THEME "$login_theme"
validate_nonempty IAM_DISPLAY_NAME "$display_name"
validate_lifespan IAM_ACCESS_TOKEN_LIFESPAN "$access_token_lifespan"

# Reads COMPANY_SIGN_IN_PROVIDERS into company_* maps, or refuses before anything
# is read or written. The value holds secrets, so no message repeats any of it.
company_slugs=()
declare -A company_name=() company_issuer=() company_client=() company_secret=() company_domains=() company_approval=()
company_setting_failure() {
  echo "COMPANY_SIGN_IN_PROVIDERS entry $1 is not valid: $2" >&2
  exit 2
}
read_company_providers() {
  local entry number=0 slug name provider_issuer client secret domains approval extra domain seen_domains=" " entries=() list=()
  [[ -n "$company_providers" ]] || return 0
  if [[ "$company_providers" == *[[:cntrl:]]* ]]; then company_setting_failure 0 'use one line'; fi
  IFS=';' read -ra entries <<<"$company_providers"
  for entry in "${entries[@]}"; do
    number=$((number + 1))
    IFS='|' read -r slug name provider_issuer client secret domains approval extra <<<"$entry"
    [[ -z "$extra" && "$(tr -cd '|' <<<"$entry" | wc -c)" -eq 6 ]] || company_setting_failure "$number" 'it needs exactly seven fields'
    [[ "$slug" =~ ^[a-z0-9]([a-z0-9-]{0,28}[a-z0-9])$ && -z "${company_name[$slug]:-}" ]] ||
      company_setting_failure "$number" 'the short name must be unique, with 2 to 30 lower-case letters, digits or hyphens'
    [[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9\ .,\&\'()-]{0,59}$ ]] || company_setting_failure "$number" 'the company name has unsupported characters'
    # Plain HTTP only to this machine, for tests.
    [[ "$provider_issuer" =~ ^(https://[A-Za-z0-9.-]+(:[0-9]{1,5})?|http://(localhost|127\.0\.0\.1)(:[0-9]{1,5})?)(/[A-Za-z0-9._~/-]*)?$ ]] ||
      company_setting_failure "$number" 'the issuer must be an HTTPS address'
    # A shared issuer would let anyone with an account at that service in.
    case "$provider_issuer" in
      https://accounts.google.com*|https://appleid.apple.com*|*/common/*|*/organizations/*|*/consumers/*|*/9188040d-6c67-4c5b-b112-36a304b66dad/*)
        company_setting_failure "$number" 'the issuer must belong to this one company' ;;
    esac
    [[ "$client" =~ ^[A-Za-z0-9._~:/-]{1,200}$ ]] || company_setting_failure "$number" 'the client ID has unsupported characters'
    [[ "$secret" =~ ^[A-Za-z0-9._~+/=!@#%^*:,-]{8,300}$ ]] || company_setting_failure "$number" 'the client secret is missing or has unsupported characters'
    [[ "$approval" =~ ^[A-Za-z0-9._:/-]{4,120}$ ]] || company_setting_failure "$number" 'the approval reference is missing'
    [[ "$domains" =~ ^[a-z0-9.,-]+$ && "$domains" != *, ]] || company_setting_failure "$number" 'the email domains are missing or not in lower case'
    IFS=',' read -ra list <<<"$domains"
    for domain in "${list[@]}"; do
      [[ "$domain" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || company_setting_failure "$number" 'an email domain is not valid'
      [[ "$seen_domains" != *" $domain "* ]] || company_setting_failure "$number" 'an email domain is used twice'
      case "$domain" in
        gmail.com|googlemail.com|outlook.com|hotmail.com|live.com|msn.com|yahoo.com|ymail.com|icloud.com|me.com|aol.com|proton.me|protonmail.com|gmx.com|mail.com)
          company_setting_failure "$number" 'a public email service is not a company domain' ;;
      esac
      seen_domains+="$domain "
    done
    company_slugs+=("$slug") company_name[$slug]="$name" company_issuer[$slug]="$provider_issuer" company_client[$slug]="$client"
    company_secret[$slug]="$secret" company_domains[$slug]="$domains" company_approval[$slug]="$approval"
  done
}
read_company_providers
if (( ${#company_slugs[@]} > 0 )); then
  # A first company sign-in makes the account without the sign-up form, so it would skip the terms box.
  if [[ "$terms_required" == true ]]; then
    echo 'COMPANY_SIGN_IN_PROVIDERS cannot be used with IAM_TERMS_ACCEPTANCE_REQUIRED=true yet: those people would not be asked for the terms' >&2
    exit 2
  fi
  if [[ "$sign_in_methods" != true ]]; then
    echo 'COMPANY_SIGN_IN_PROVIDERS needs IAM_OPTIONAL_SIGN_IN_METHODS=true' >&2
    exit 2
  fi
fi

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
kcadm_read_cache="$kcadm_config_dir/reads"
mkdir "$kcadm_read_cache"
# Every kcadm call starts its own JVM, and a deploy waits for this script. Three
# start-up savings, none of which changes what any command does:
# - One JVM: the image's helper (infra/keycloak/admin-session) runs kcadm's own
#   commands one after another in the same process. Without the helper, or if it
#   stops, every command starts kcadm itself, with the settings below.
# - JVM: quick compiler tier, serial collector, and a class archive the first
#   call writes into this run's private directory for the later calls. JVM
#   messages go to stderr only, never into the output this script parses.
# - Reads: an identical successful read since the last write is answered from
#   this run's own copy. Any create, update or delete clears every copy first,
#   so each check after a write still reads the engine. The broker and user
#   storage guard always reads the engine (kcadm_live): its second run looks
#   for providers added while this script was working.
kcadm_jvm_options="-XX:TieredStopAtLevel=1 -XX:+UseSerialGC -XX:+AutoCreateSharedArchive -XX:SharedArchiveFile=$kcadm_config_dir/kcadm.jsa -Xlog:disable -Xlog:all=warning:stderr"
kcadm_session="$kcadm_config_dir/session"
kcadm_start_session() {
  local client="${kcadm%/*}/client" cli
  cli=$(printf '%s:' "$client"/keycloak-admin-cli-[0-9]*.jar)
  [[ -f "$client/accesslobby-admin-session.jar" ]] || return 0
  mkdir "$kcadm_session"
  mkfifo "$kcadm_session/ask" "$kcadm_session/answer"
  "${JAVA_HOME:+$JAVA_HOME/bin/}java" -XX:TieredStopAtLevel=1 -XX:+UseSerialGC -Xlog:disable -Xlog:all=warning:stderr \
    --add-opens=java.base/java.security=ALL-UNNAMED --enable-native-access=ALL-UNNAMED "-Dkc.lib.dir=$client/lib" \
    -cp "$cli$client/accesslobby-admin-session.jar" AdminSession "$kcadm_session" \
    <"$kcadm_session/ask" >"$kcadm_session/answer" &
  # Open for reading too, so that asking a session that stopped never ends this script.
  exec {kcadm_ask}<>"$kcadm_session/ask" {kcadm_answer}<"$kcadm_session/answer"
  : >"$kcadm_session/on"
}
kcadm_live() {
  local status
  if [[ -f "$kcadm_session/on" ]]; then
    printf '%s\0' "$(($# + 2))" "$@" --config "$kcadm_config_dir/config" >&"$kcadm_ask"
    if IFS= read -r status <&"$kcadm_answer"; then
      cat -- "$kcadm_session/err" >&2
      cat -- "$kcadm_session/out"
      return "$status"
    fi
    rm -f -- "$kcadm_session/on"
    echo 'The shared admin session stopped; each command now starts its own' >&2
  fi
  KC_OPTS="$kcadm_jvm_options" "$kcadm" "$@" --config "$kcadm_config_dir/config"
}
kcadm_start_session
kcadm_cache_key() {
  local key
  key=$(printf '%s\0' "$@" | sha256sum)
  printf '%s' "$kcadm_read_cache/${key%% *}"
}
# Sign-in step settings are read one by one (authentication/config/<id>), up
# to about twenty per run. The realm's partial export lists all of them in one
# read, so the first such read since the last write loads every one into this
# run's copies, under the same key as its own read. The export is a read: it
# changes nothing. Any write clears these copies like every other, so a check
# after a write reads the engine again. An entry the export masks, or one it
# does not list, is read on its own as before.
kcadm_load_step_settings() {
  # kcadm prints the export indented two spaces per level: the list opens on
  # `  "authenticatorConfig" : [ {`, entries are split by `  }, {` and it
  # closes on `  } ]`. Each entry's own fields are indented four spaces.
  local export line in_list=false entry="" id=""
  if ! export=$(kcadm_live create "realms/$realm/partial-export" -o 2>/dev/null); then
    : >"$kcadm_read_cache/step-settings-loaded"
    return 0
  fi
  while IFS= read -r line; do
    if [[ "$in_list" != true ]]; then
      [[ "$line" == '  "authenticatorConfig" : [ {' ]] && in_list=true
      continue
    fi
    if [[ "$line" == '  }'* ]]; then
      if [[ -n "$id" && "$entry" != *'**********'* ]]; then
        printf '{\n%s}\n' "$entry" >"$(kcadm_cache_key get "authentication/config/$id" -r "$realm")"
      fi
      entry="" id=""
      [[ "$line" == '  }, {' ]] || break
      continue
    fi
    [[ "$line" == '    '* ]] || break
    entry+="$line"$'\n'
    if [[ -z "$id" && "$line" =~ ^\ {4}\"id\"\ :\ \"([A-Za-z0-9-]+)\" ]]; then id="${BASH_REMATCH[1]}"; fi
  done <<<"$export"
  : >"$kcadm_read_cache/step-settings-loaded"
}
kcadm_run() {
  local key output
  if [[ "${1:-}" != get ]]; then
    rm -f -- "$kcadm_read_cache"/*
    kcadm_live "$@"
    return
  fi
  key=$(kcadm_cache_key "$@")
  if [[ ! -f "$key" && $# -eq 4 && "$2" == authentication/config/* && "$3" == -r && "$4" == "$realm" &&
        ! -f "$kcadm_read_cache/step-settings-loaded" ]]; then
    kcadm_load_step_settings
  fi
  if [[ -f "$key" ]]; then
    cat -- "$key"
    return 0
  fi
  output=$(kcadm_live "$@") || return
  printf '%s\n' "$output" >"$key"
  printf '%s\n' "$output"
}

# AccessLobby signs its own accounts in (ADR 021). The one exception is a
# company the owner approved (SSO-001). Inspect configured brokers, including
# hidden, disabled and organization ones, and external user storage. Anything but
# this script's own company providers refuses. Never remove providers or migrate
# existing users. company_present lists the company providers that exist.
company_present=""
own_authentication_failure() {
  echo "Own-authentication policy refused: $1 inventory is not empty or unavailable" >&2
  exit 1
}
require_own_authentication() {
  # JSON whitespace is space, horizontal tab, CR and LF only. POSIX [:space:]
  # additionally accepts form-feed and vertical-tab, which are invalid JSON.
  local providers storage rows alias type enabled empty_array=$'^[ \t\r\n]*\\[[ \t\r\n]*\\][ \t\r\n]*$'
  company_present=""
  providers=$(kcadm_live get identity-provider/instances -r "$realm" -q first=0 -q max=1 2>/dev/null) ||
    own_authentication_failure identity-provider
  if [[ ! "$providers" =~ $empty_array ]]; then
    # One row that is not ours is enough to refuse.
    [[ "$providers" =~ \"alias\"[[:space:]]*:[[:space:]]*\"company- ]] || own_authentication_failure identity-provider
    rows=$(kcadm_live get identity-provider/instances -r "$realm" -q first=0 -q max=1000 --format csv --noquotes \
      --fields alias,providerId,enabled 2>/dev/null) && [[ -n "$rows" ]] || own_authentication_failure identity-provider
    while IFS=, read -r alias type enabled; do
      [[ "$alias" =~ ^company-[a-z0-9-]{2,30}$ && "$type" == oidc && ( "$enabled" == true || "$enabled" == false ) ]] ||
        own_authentication_failure identity-provider
      company_present+="$alias,$enabled"$'\n'
    done <<<"$rows"
  fi
  if ! storage=$(kcadm_live get components -r "$realm" -q type=org.keycloak.storage.UserStorageProvider 2>/dev/null) ||
     [[ ! "$storage" =~ $empty_array ]]; then
    own_authentication_failure user-storage
  fi
}
# After every write: exactly the companies set up in this run are on.
require_only_approved_companies() {
  local alias enabled wanted
  while IFS=, read -r alias enabled; do
    [[ -n "$alias" ]] || continue
    wanted=false
    if [[ " ${company_ready[*]:-} " == *" $alias "* ]]; then wanted=true; fi
    [[ "$enabled" == "$wanted" ]] || own_authentication_failure identity-provider
  done <<<"$company_present"
  for alias in ${company_ready[@]+"${company_ready[@]}"}; do
    grep -Fxq "$alias,true" <<<"$company_present" || own_authentication_failure identity-provider
  done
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

require_admin_events_expiration() {
  local document
  if ! document=$(kcadm_run get "realms/$realm" 2>/dev/null) ||
     ! grep -Eq "\"adminEventsExpiration\"[[:space:]]*:[[:space:]]*\"${admin_events_expiration}\"" <<<"$document"; then
    echo "Realm reconciliation mismatch for adminEventsExpiration; expected ${admin_events_expiration}" >&2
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
  local rows requirement provider level index subflow name redirector=0
  rows=$(kcadm_run get "authentication/flows/$flow_alias/executions" -r "$realm" \
    --format csv --noquotes --fields requirement,providerId,level,index,authenticationFlow,displayName) || return 1
  while IFS=, read -r requirement provider level index subflow name; do
    [[ -z "$requirement$provider$level$index" ]] && continue
    [[ "$subflow" == true ]] && provider="flow:$name"
    # SSO-001: the step that follows a company's own start address sits between
    # the cookie and the forms. It does nothing without that address, so both
    # shapes are the reviewed one.
    if [[ "$requirement,$provider,$level,$index" == ALTERNATIVE,identity-provider-redirector,0,1 ]]; then redirector=1; continue; fi
    if [[ "$level" == 0 && "$index" =~ ^[0-9]+$ ]]; then index=$((index - redirector)); fi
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

# "Skip this step after signing in with credential $3", in sub-flow $1.
credential_condition_configured() {
  local rows provider config details
  rows=$(kcadm_run get "authentication/flows/$1/executions" -r "$realm" \
    --format csv --noquotes --fields providerId,authenticationConfig) || return 1
  while IFS=, read -r provider config; do
    [[ "$provider" == conditional-credential && -n "$config" ]] || continue
    details=$(kcadm_run get "authentication/config/$config" -r "$realm") || return 1
    grep -Eq "\"alias\"[[:space:]]*:[[:space:]]*\"$2\"" <<<"$details" &&
      grep -Eq "\"credentials\"[[:space:]]*:[[:space:]]*\"$3\"" <<<"$details" &&
      grep -Eq '"included"[[:space:]]*:[[:space:]]*"false"' <<<"$details"
    return
  done <<<"$rows"
  return 1
}

owned_flow_matches() {
  local shape
  shape=$(owned_flow_shape) || return 1
  [[ "$shape" == "$expected_flow_shape" ]] &&
    credential_condition_configured "$second_step_alias" "$passkey_condition_alias" webauthn-passwordless
}

add_execution() {
  kcadm_run create "authentication/flows/$1/executions/execution" -r "$realm" -i \
    -b "{\"provider\":\"$2\",\"priority\":$3}"
}

add_subflow() {
  kcadm_run create "authentication/flows/$1/executions/flow" -r "$realm" -i \
    -b "{\"alias\":\"$2\",\"type\":\"basic-flow\",\"priority\":$3,\"description\":\"$4\"}" >/dev/null
}

add_condition() {
  local execution
  execution=$(add_execution "$1" "$2" "$3")
  [[ "$execution" =~ ^[A-Za-z0-9-]+$ ]] || sign_in_failure "condition $4 was not created"
  kcadm_run create "authentication/executions/$execution/config" -r "$realm" -b "{\"alias\":\"$4\",\"config\":$5}" >/dev/null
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
  kcadm_run create authentication/flows -r "$realm" -s "alias=$flow_alias" -s providerId=basic-flow \
    -s topLevel=true -s builtIn=false \
    -s 'description=AccessLobby sign-in: password or passkey, then a second step only for people who set one up' >/dev/null
  add_execution "$flow_alias" auth-cookie 10 >/dev/null
  add_subflow "$flow_alias" "$forms_alias" 20 'Password or passkey sign-in'
  add_execution "$forms_alias" auth-username-password-form 10 >/dev/null
  add_subflow "$forms_alias" "$second_step_alias" 20 'Optional second step for people who set one up'
  add_execution "$second_step_alias" conditional-user-configured 10 >/dev/null
  add_condition "$second_step_alias" conditional-credential 20 "$passkey_condition_alias" \
    '{"credentials":"webauthn-passwordless","included":"false"}'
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

# Sign-up asks for one name (REG-002): the last name stays in the profile for
# people who have one, and is not required. Every other profile rule is kept as
# it is. kcadm prints an attribute's own fields indented four spaces. The image
# has no awk, so this reads line by line.
without_required_last_name() {
  local line attribute='' skipping=false
  while IFS= read -r line; do
    [[ "$line" != '    "name" : '* ]] || attribute="$line"
    if [[ "$attribute" == *'"lastName",' && "$line" == '    "required" : {'* ]]; then
      [[ "$line" == *'}'* ]] || skipping=true
      continue
    fi
    if [[ "$skipping" == true ]]; then
      [[ "$line" != '    }'* ]] || skipping=false
      continue
    fi
    printf '%s\n' "$line"
  done
}
ensure_one_name() {
  local profile wanted
  profile=$(kcadm_run get users/profile -r "$realm") || sign_in_failure 'the sign-up profile is unavailable'
  wanted=$(without_required_last_name <<<"$profile")
  [[ "$wanted" != "$profile" ]] || return 0
  printf '%s\n' "$wanted" >"$kcadm_config_dir/profile.json"
  kcadm_run update users/profile -r "$realm" -f "$kcadm_config_dir/profile.json" >/dev/null ||
    sign_in_failure 'the sign-up profile could not be saved'
  rm -f -- "$kcadm_config_dir/profile.json"
  profile=$(kcadm_run get users/profile -r "$realm") || sign_in_failure 'the sign-up profile is unavailable'
  [[ "$(without_required_last_name <<<"$profile")" == "$profile" ]] ||
    sign_in_failure 'the last name is still required at sign-up'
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

# Operator step-up (MFA-001). The website asks for level 2 when an operator opens
# the console; only this flow can grant it. It is bound to the website's client
# alone, so other apps keep the realm flow. Level 1 is the same sign-in as
# above. Level 2 is a second step done now (authenticator code, security key,
# passkey or recovery code): it is never carried over from an earlier sign-in. An
# operator who has none chooses one on the website first; the engine itself only
# offers an authenticator app. A passkey counts because the realm requires it to
# check the person (fingerprint, face or PIN) as well as the device. A step already
# done in the same sign-in counts, because the engine accepts each code once and
# would otherwise make the person wait for the next one. The engine also uses
# these levels to protect the second steps themselves: removing one, or adding
# another, needs level 2, so an open session alone cannot replace them. That is
# why level 2 lists every second step: a lost phone must not block recovery.
step_up_client=accesslobby-web
step_up_level_age=36000
step_up_shape='ALTERNATIVE,auth-cookie,0,0
ALTERNATIVE,flow:accesslobby-step-up-levels,0,1
CONDITIONAL,flow:accesslobby-step-up-level-1,1,0
REQUIRED,conditional-level-of-authentication,2,0
REQUIRED,auth-username-password-form,2,1
CONDITIONAL,flow:accesslobby-step-up-second-step,2,2
REQUIRED,conditional-user-configured,3,0
REQUIRED,conditional-credential,3,1
ALTERNATIVE,auth-otp-form,3,2
ALTERNATIVE,webauthn-authenticator,3,3
ALTERNATIVE,auth-recovery-authn-code-form,3,4
CONDITIONAL,flow:accesslobby-step-up-level-2,1,1
REQUIRED,conditional-level-of-authentication,2,0
CONDITIONAL,flow:accesslobby-step-up-code,2,1
REQUIRED,conditional-user-configured,3,0
REQUIRED,conditional-credential,3,1
ALTERNATIVE,auth-otp-form,3,2
ALTERNATIVE,webauthn-authenticator,3,3
ALTERNATIVE,auth-recovery-authn-code-form,3,4
ALTERNATIVE,webauthn-authenticator-passwordless,3,5
CONDITIONAL,flow:accesslobby-step-up-first-setup,2,2
REQUIRED,conditional-credential,3,0
REQUIRED,auth-otp-form,3,1
REQUIRED,allow-access-authenticator,2,3'
step_up_factors='otp##webauthn##recovery-authn-codes##webauthn-passwordless'

# Run one of the flow helpers above against the step-up flow instead.
for_step_up() {
  local flow_alias=accesslobby-step-up expected_flow_shape="$step_up_shape"
  local second_step_alias=accesslobby-step-up-second-step passkey_condition_alias=accesslobby-step-up-passkey-skips-second-step
  "$@"
}

level_condition_configured() {
  local rows provider config details
  rows=$(kcadm_run get "authentication/flows/$1/executions" -r "$realm" \
    --format csv --noquotes --fields providerId,authenticationConfig) || return 1
  while IFS=, read -r provider config; do
    [[ "$provider" == conditional-level-of-authentication && -n "$config" ]] || continue
    details=$(kcadm_run get "authentication/config/$config" -r "$realm") || return 1
    grep -Eq "\"loa-condition-level\"[[:space:]]*:[[:space:]]*\"$2\"" <<<"$details" &&
      grep -Eq "\"loa-max-age\"[[:space:]]*:[[:space:]]*\"$3\"" <<<"$details"
    return
  done <<<"$rows"
  return 1
}

step_up_flow_matches() {
  for_step_up owned_flow_matches &&
    level_condition_configured accesslobby-step-up-level-1 1 "$step_up_level_age" &&
    level_condition_configured accesslobby-step-up-level-2 2 0 &&
    credential_condition_configured accesslobby-step-up-code accesslobby-step-up-code-already-done "$step_up_factors" &&
    credential_condition_configured accesslobby-step-up-first-setup accesslobby-step-up-setup-not-needed "$step_up_factors"
}

create_step_up_flow() {
  local level1=accesslobby-step-up-level-1 level2=accesslobby-step-up-level-2
  local code=accesslobby-step-up-code setup=accesslobby-step-up-first-setup
  kcadm_run create authentication/flows -r "$realm" -s "alias=$flow_alias" -s providerId=basic-flow \
    -s topLevel=true -s builtIn=false \
    -s 'description=AccessLobby website sign-in, with a second step for operators' >/dev/null
  add_execution "$flow_alias" auth-cookie 10 >/dev/null
  add_subflow "$flow_alias" accesslobby-step-up-levels 20 'Sign-in levels'
  add_subflow accesslobby-step-up-levels "$level1" 10 'Ordinary sign-in'
  add_condition "$level1" conditional-level-of-authentication 10 accesslobby-step-up-level-1-condition \
    "{\"loa-condition-level\":\"1\",\"loa-max-age\":\"$step_up_level_age\"}"
  add_execution "$level1" auth-username-password-form 20 >/dev/null
  add_subflow "$level1" "$second_step_alias" 30 'Optional second step for people who set one up'
  add_execution "$second_step_alias" conditional-user-configured 10 >/dev/null
  add_condition "$second_step_alias" conditional-credential 20 "$passkey_condition_alias" \
    '{"credentials":"webauthn-passwordless","included":"false"}'
  add_execution "$second_step_alias" auth-otp-form 30 >/dev/null
  add_execution "$second_step_alias" webauthn-authenticator 40 >/dev/null
  add_execution "$second_step_alias" auth-recovery-authn-code-form 50 >/dev/null
  add_subflow accesslobby-step-up-levels "$level2" 20 'Operator access'
  add_condition "$level2" conditional-level-of-authentication 10 accesslobby-step-up-level-2-condition \
    '{"loa-condition-level":"2","loa-max-age":"0"}'
  add_subflow "$level2" "$code" 20 'Second step, unless done in this sign-in'
  add_execution "$code" conditional-user-configured 10 >/dev/null
  add_condition "$code" conditional-credential 20 accesslobby-step-up-code-already-done \
    "{\"credentials\":\"$step_up_factors\",\"included\":\"false\"}"
  add_execution "$code" auth-otp-form 30 >/dev/null
  add_execution "$code" webauthn-authenticator 40 >/dev/null
  add_execution "$code" auth-recovery-authn-code-form 50 >/dev/null
  add_execution "$code" webauthn-authenticator-passwordless 60 >/dev/null
  add_subflow "$level2" "$setup" 30 'Set up an authenticator app when there is no second step yet'
  add_condition "$setup" conditional-credential 10 accesslobby-step-up-setup-not-needed \
    "{\"credentials\":\"$step_up_factors\",\"included\":\"false\"}"
  add_execution "$setup" auth-otp-form 20 >/dev/null
  # The engine refuses a level whose every step was skipped, so level 2 ends with
  # a step that always succeeds. It is reached only past the two steps above.
  add_execution "$level2" allow-access-authenticator 40 >/dev/null
  apply_flow_requirements
}

# Sets step_up_client_id and step_up_binding (a flow ID, or empty).
read_step_up_client() {
  local rows id client document
  step_up_client_id="" step_up_binding=""
  rows=$(kcadm_run get clients -r "$realm" -q "clientId=$step_up_client" --format csv --noquotes --fields id,clientId) ||
    sign_in_failure 'the website client is unavailable'
  while IFS=, read -r id client; do
    if [[ "$client" == "$step_up_client" ]]; then step_up_client_id="$id"; fi
  done <<<"$rows"
  [[ -n "$step_up_client_id" ]] || return 0
  # Whole document: "--fields" prints the engine's nested maps as empty.
  document=$(kcadm_run get "clients/$step_up_client_id" -r "$realm") ||
    sign_in_failure 'the website client is unavailable'
  if [[ "$document" =~ \"browser\"[[:space:]]*:[[:space:]]*\"([A-Za-z0-9-]+)\" ]]; then step_up_binding="${BASH_REMATCH[1]}"; fi
  step_up_levels_mapped=false
  if grep -Fq '"acr.loa.map" : "{"1":1,"2":2}"' <<<"${document//\\/}"; then step_up_levels_mapped=true; fi
}

# Every step names how the person signed in, as in the realm flow (ADR 035).
step_up_references() {
  local mode="$1" rows step provider config value
  rows=$(kcadm_run get authentication/flows/accesslobby-step-up/executions -r "$realm" \
    --format csv --noquotes --fields id,providerId,authenticationConfig) || sign_in_failure 'the step-up flow is unavailable'
  while IFS=, read -r step provider config; do
    case "$provider" in
      auth-username-password-form) value=pwd ;;
      auth-otp-form|auth-recovery-authn-code-form) value=otp ;;
      webauthn-authenticator|webauthn-authenticator-passwordless) value=hwk ;;
      *) continue ;;
    esac
    if [[ "$mode" == set ]]; then
      set_reference "$step" "$config" "$value"
    else
      reference_is "$config" "$value" || sign_in_failure 'step-up sign-in method references do not match'
    fi
  done <<<"$rows"
}

ensure_operator_step_up() {
  local id
  read_step_up_client
  id=$(for_step_up owned_flow_id)
  if [[ -n "$step_up_binding" && "$step_up_binding" != "$id" ]]; then
    sign_in_failure 'the website uses a different sign-in flow; review the binding before changing it'
  fi
  if [[ "$operator_mfa" != true ]]; then
    # The flow is kept for later review; the website only stops using it.
    [[ -z "$step_up_binding" ]] ||
      kcadm_run update "clients/$step_up_client_id" -r "$realm" -s 'authenticationFlowBindingOverrides.browser=' >/dev/null
  else
    [[ -n "$step_up_client_id" ]] || sign_in_failure 'operator step-up needs the website client'
    if [[ -n "$id" ]] && ! step_up_flow_matches; then
      # Same rule as the realm flow: rebuild a partial one, never a bound one.
      [[ -z "$step_up_binding" ]] ||
        sign_in_failure 'the bound accesslobby-step-up flow differs from the reviewed shape; inspect it privately'
      kcadm_run delete "authentication/flows/$id" -r "$realm" >/dev/null ||
        sign_in_failure 'the unbound accesslobby-step-up flow could not be replaced'
      id=''
    fi
    if [[ -z "$id" ]]; then
      for_step_up create_step_up_flow
      id=$(for_step_up owned_flow_id)
    fi
    step_up_flow_matches || sign_in_failure 'the accesslobby-step-up flow does not match the reviewed shape'
    step_up_references set
    if [[ "$step_up_binding" != "$id" || "$step_up_levels_mapped" != true ]]; then
      kcadm_run update "clients/$step_up_client_id" -r "$realm" -s "authenticationFlowBindingOverrides.browser=$id" \
        -s 'attributes."acr.loa.map"="{\"1\":1,\"2\":2}"' >/dev/null
    fi
    step_up_references check
  fi
  read_step_up_client
  if [[ "$operator_mfa" == true ]]; then
    [[ "$step_up_binding" == "$id" && "$step_up_levels_mapped" == true ]] || sign_in_failure 'the website does not use the step-up flow'
  else
    [[ -z "$step_up_binding" ]] || sign_in_failure 'the website still uses the step-up flow'
  fi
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

# Sign-in checks (SIC-001): two required actions from the image's own extension.
# They run after a password sign-in, in this order, and only for people without a
# second step. The realm role exempts the automatic sign-in check accounts.
sign_in_check_role=accesslobby-sign-in-check
ensure_sign_in_checks() {
  local rows alias wanted priority line
  if ! kcadm_run get "roles/$sign_in_check_role" -r "$realm" >/dev/null 2>&1; then
    kcadm_run create roles -r "$realm" -s "name=$sign_in_check_role" \
      -s 'description=Automatic sign-in checks: no email code on a new browser, no compulsory second step (SIC-001)' >/dev/null ||
      sign_in_failure 'the sign-in check role could not be created'
  fi
  rows=$(kcadm_run get authentication/required-actions -r "$realm" --format csv --noquotes \
    --fields alias,enabled,defaultAction,priority) || sign_in_failure 'required actions are unavailable'
  for line in "accesslobby-new-device-code $new_browser_code 1" "accesslobby-second-step-required $second_step_required 2"; do
    read -r alias wanted priority <<<"$line"
    if ! grep -q "^$alias," <<<"$rows"; then
      kcadm_run create authentication/register-required-action -r "$realm" \
        -s "providerId=$alias" -s "name=$alias" >/dev/null ||
        sign_in_failure "the image has no $alias check; build the IAM image from this revision"
    fi
    grep -Fxq "$alias,$wanted,false,$priority" <<<"$rows" ||
      kcadm_run update "authentication/required-actions/$alias" -r "$realm" \
        -s "enabled=$wanted" -s defaultAction=false -s "priority=$priority" >/dev/null
  done
  rows=$(kcadm_run get authentication/required-actions -r "$realm" --format csv --noquotes \
    --fields alias,enabled,defaultAction,priority) || sign_in_failure 'required actions are unavailable'
  grep -Fxq "accesslobby-new-device-code,$new_browser_code,false,1" <<<"$rows" &&
    grep -Fxq "accesslobby-second-step-required,$second_step_required,false,2" <<<"$rows" ||
    sign_in_failure 'the sign-in checks do not match their switches'
  sign_in_check_found=0
  local account id
  IFS=, read -r -a accounts <<<"$sign_in_check_accounts"
  for account in "${accounts[@]}"; do
    id=$(kcadm_run get users -r "$realm" -q "username=$account" -q exact=true --fields id --format csv --noquotes) ||
      sign_in_failure 'the sign-in check accounts could not be read'
    [[ "$id" =~ ^[0-9a-f-]{36}$ ]] || continue
    if ! kcadm_run get "users/$id/role-mappings/realm" -r "$realm" --fields name --format csv --noquotes |
        grep -Fxq "$sign_in_check_role"; then
      kcadm_run add-roles -r "$realm" --uid "$id" --rolename "$sign_in_check_role" >/dev/null ||
        sign_in_failure 'the sign-in check role could not be given'
    fi
    sign_in_check_found=$((sign_in_check_found + 1))
  done
  if (( sign_in_check_found < ${#accounts[@]} )); then
    echo "Warning: $(( ${#accounts[@]} - sign_in_check_found )) of ${#accounts[@]} sign-in check accounts were not found; they get no exemption" >&2
  fi
  sign_in_check_accounts_result="${sign_in_check_found}/${#accounts[@]}"
}

# A password reset changes the password only (RST-001). The person then signs in
# again as usual, with the second step they already have, if any. The engine's
# own flow is adjusted in place because the realm keeps using it: its extra
# authenticator step is off and its email step ends in a new sign-in. This has no
# off switch, and it runs before the realm update that can switch resets on.
reset_flow='authentication/flows/reset%20credentials/executions'
read_reset_flow() {
  local rows id requirement provider level priority config parent="" parent_requirement="" parent_priority=""
  reset_email_id="" reset_email_config="" reset_extra_id="" reset_extra_priority=""
  rows=$(kcadm_run get "$reset_flow" -r "$realm" --format csv --noquotes \
    --fields id,requirement,providerId,level,priority,authenticationConfig) ||
    sign_in_failure 'the password reset flow is unavailable'
  while IFS=, read -r id requirement provider level priority config; do
    if [[ "$level" == 0 ]]; then parent="$id" parent_requirement="$requirement" parent_priority="$priority"; fi
    if [[ "$provider" == reset-credential-email && "$level" == 0 && "$requirement" == REQUIRED ]]; then
      reset_email_id="$id" reset_email_config="$config"
    elif [[ "$provider" == reset-otp && "$parent_requirement" != DISABLED ]]; then
      reset_extra_id="$parent" reset_extra_priority="$parent_priority"
    fi
  done <<<"$rows"
  [[ -n "$reset_email_id" ]] || sign_in_failure 'the password reset flow has no required email step'
}
reset_signs_in_again() {
  local details
  [[ -n "$reset_email_config" ]] || return 1
  details=$(kcadm_run get "authentication/config/$reset_email_config" -r "$realm") || return 1
  grep -Eq '"force-login"[[:space:]]*:[[:space:]]*"true"' <<<"$details"
}
reconcile_password_reset() {
  local binding
  binding=$(kcadm_run get "realms/$realm" --fields resetCredentialsFlow) || sign_in_failure 'realm binding is unavailable'
  grep -Eq '"resetCredentialsFlow"[[:space:]]*:[[:space:]]*"reset credentials"' <<<"$binding" ||
    sign_in_failure 'the realm uses a different password reset flow; review it before changing it'
  read_reset_flow
  if [[ -n "$reset_extra_id" ]]; then
    [[ "$reset_extra_priority" =~ ^[0-9]+$ ]] || sign_in_failure 'execution priority is unreadable'
    kcadm_run update "$reset_flow" -r "$realm" \
      -b "{\"id\":\"$reset_extra_id\",\"requirement\":\"DISABLED\",\"priority\":$reset_extra_priority}" >/dev/null
  fi
  if [[ -z "$reset_email_config" ]]; then
    kcadm_run create "authentication/executions/$reset_email_id/config" -r "$realm" \
      -b '{"alias":"accesslobby-reset-then-sign-in","config":{"force-login":"true"}}' >/dev/null
  elif ! reset_signs_in_again; then
    kcadm_run update "authentication/config/$reset_email_config" -r "$realm" -s 'config."force-login"=true' >/dev/null
  fi
  read_reset_flow
  if [[ -n "$reset_extra_id" ]] || ! reset_signs_in_again; then
    sign_in_failure 'a password reset must end in a new sign-in'
  fi
}

# Sign-in through an approved company's own system (SSO-001).
#
# First time: a new address gets an account; an address that already has one is
# linked only after that account's own password, so a company cannot take over an
# account by naming its address. Every time: the person's own second step, if they
# set one up, is still asked for.
company_first_shape='ALTERNATIVE,idp-create-user-if-unique,0,0
ALTERNATIVE,flow:accesslobby-company-existing-account,0,1
REQUIRED,idp-confirm-link,1,0
REQUIRED,idp-username-password-form,1,1'
company_after_shape='CONDITIONAL,flow:accesslobby-company-second-step,0,0
REQUIRED,conditional-user-configured,1,0
ALTERNATIVE,auth-otp-form,1,1
ALTERNATIVE,webauthn-authenticator,1,2
ALTERNATIVE,auth-recovery-authn-code-form,1,3
REQUIRED,allow-access-authenticator,0,1'
company_ready=()

create_company_flow() {
  kcadm_run create authentication/flows -r "$realm" -s "alias=$flow_alias" -s providerId=basic-flow \
    -s topLevel=true -s builtIn=false -s 'description=AccessLobby company sign-in' >/dev/null
  if [[ "$flow_alias" == accesslobby-company-first ]]; then
    add_execution "$flow_alias" idp-create-user-if-unique 10 >/dev/null
    add_subflow "$flow_alias" accesslobby-company-existing-account 20 'Link an existing account after its own password'
    add_execution accesslobby-company-existing-account idp-confirm-link 10 >/dev/null
    add_execution accesslobby-company-existing-account idp-username-password-form 20 >/dev/null
  else
    add_subflow "$flow_alias" accesslobby-company-second-step 10 'The second step of people who set one up'
    add_execution accesslobby-company-second-step conditional-user-configured 10 >/dev/null
    add_execution accesslobby-company-second-step auth-otp-form 20 >/dev/null
    add_execution accesslobby-company-second-step webauthn-authenticator 30 >/dev/null
    add_execution accesslobby-company-second-step auth-recovery-authn-code-form 40 >/dev/null
    # A flow whose every step was skipped is refused, so it ends with one that always succeeds.
    add_execution "$flow_alias" allow-access-authenticator 20 >/dev/null
  fi
  apply_flow_requirements
}
ensure_company_flow() {
  local flow_alias="$1" expected_flow_shape="$2" id
  id=$(owned_flow_id)
  if [[ -n "$id" && "$(owned_flow_shape)" != "$expected_flow_shape" ]]; then
    # In use, the engine refuses this delete: a changed flow is then reviewed by a person.
    kcadm_run delete "authentication/flows/$id" -r "$realm" >/dev/null 2>&1 ||
      sign_in_failure "the $flow_alias flow differs from the reviewed shape; inspect it privately"
    id=''
  fi
  [[ -n "$id" ]] || create_company_flow
  [[ "$(owned_flow_shape)" == "$expected_flow_shape" ]] || sign_in_failure "the $flow_alias flow does not match the reviewed shape"
}
# Follow a company's start address (kc_idp_hint) in flow $1. Added once and kept.
ensure_company_redirector() {
  local execution
  if kcadm_run get "authentication/flows/$1/executions" -r "$realm" --format csv --noquotes --fields providerId |
     grep -Fxq identity-provider-redirector; then return 0; fi
  execution=$(add_execution "$1" identity-provider-redirector 15)
  [[ "$execution" =~ ^[A-Za-z0-9-]+$ ]] || sign_in_failure 'the company sign-in step was not created'
  kcadm_run update "authentication/flows/$1/executions" -r "$realm" \
    -b "{\"id\":\"$execution\",\"requirement\":\"ALTERNATIVE\",\"priority\":15}" >/dev/null
}
# With no company left, both flows go back to the shape that earlier releases expect.
remove_company_redirector() {
  local rows execution provider
  rows=$(kcadm_run get "authentication/flows/$1/executions" -r "$realm" --format csv --noquotes --fields id,providerId) || return 0
  while IFS=, read -r execution provider; do
    if [[ "$provider" == identity-provider-redirector ]]; then
      kcadm_run delete "authentication/executions/$execution" -r "$realm" >/dev/null
    fi
  done <<<"$rows"
}
json_text() {
  if [[ "$1" =~ \"$2\"[[:space:]]*:[[:space:]]*\"([^\"\\]*)\" ]]; then printf '%s' "${BASH_REMATCH[1]}"; fi
}
# The company's published addresses, or on a bad day those already saved for the same issuer.
company_metadata() {
  local slug="$1" document field value
  document=$(kcadm_run create identity-provider/import-config -r "$realm" -o \
    -b "{\"providerId\":\"oidc\",\"fromUrl\":\"${company_issuer[$slug]%/}/.well-known/openid-configuration\"}" 2>/dev/null) || document=""
  if [[ "$(json_text "$document" issuer)" != "${company_issuer[$slug]}" ]]; then
    grep -q "^company-$slug," <<<"$company_present" || return 1
    document=$(kcadm_run get "identity-provider/instances/company-$slug" -r "$realm" 2>/dev/null) || return 1
    [[ "$(json_text "$document" issuer)" == "${company_issuer[$slug]}" ]] || return 1
  fi
  for field in authorizationUrl tokenUrl jwksUrl; do
    value=$(json_text "$document" "$field")
    [[ "$value" =~ ^(https://|http://(localhost|127\.0\.0\.1)[:/])[A-Za-z0-9._~:/?=%-]+$ ]] || return 1
    printf '"%s":"%s",' "$field" "$value"
  done
}
write_company_provider() {
  local slug="$1" alias="company-$1" metadata representation domains
  metadata=$(company_metadata "$slug") || return 1
  domains="${company_domains[$slug]//./\\\\.}"
  representation="$kcadm_config_dir/company.json"
  # Written only inside this job's private directory (umask 077), never echoed. The email claim
  # must be in the company's signed ID token and at one of its domains, at every sign-in.
  printf '{"alias":"%s","displayName":"%s","providerId":"oidc","enabled":true,"trustEmail":true,"storeToken":false,"addReadTokenRoleOnCreate":false,"linkOnly":false,"hideOnLogin":true,"firstBrokerLoginFlowAlias":"accesslobby-company-first","postBrokerLoginFlowAlias":"accesslobby-company-after","config":{%s"issuer":"%s","clientId":"%s","clientSecret":"%s","clientAuthMethod":"client_secret_post","defaultScope":"openid profile email","useJwksUrl":"true","validateSignature":"true","pkceEnabled":"true","pkceMethod":"S256","disableUserInfo":"true","syncMode":"IMPORT","filteredByClaim":"true","claimFilterName":"email","claimFilterValue":"(?i)[^@\\\\s]+@(%s)"}}' \
    "$alias" "${company_name[$slug]}" "$metadata" "${company_issuer[$slug]}" "${company_client[$slug]}" "${company_secret[$slug]}" \
    "${domains//,/|}" >"$representation"
  if grep -q "^$alias," <<<"$company_present"; then
    kcadm_run update "identity-provider/instances/$alias" -r "$realm" -n -f "$representation" >/dev/null
  else
    kcadm_run create identity-provider/instances -r "$realm" -f "$representation" >/dev/null
  fi
  rm -f -- "$representation"
  # A mapper added by hand could rewrite who the person is.
  [[ "$(kcadm_run get "identity-provider/instances/$alias/mappers" -r "$realm" | tr -d '[:space:]')" == '[]' ]] ||
    sign_in_failure 'an approved company has extra mappers; review them privately'
}
reconcile_company_sign_in() {
  local slug alias enabled
  # Off first. The setting and the links stay, so approving the company again restores them.
  while IFS=, read -r alias enabled; do
    [[ "$enabled" == true && -z "${company_name[${alias#company-}]:-}" ]] || continue
    kcadm_run update "identity-provider/instances/$alias" -r "$realm" -s enabled=false >/dev/null
    echo "Company sign-in: turned off one company"
  done <<<"$company_present"
  if (( ${#company_slugs[@]} == 0 )); then
    if [[ -n "$company_present" ]]; then
      remove_company_redirector "$flow_alias"
      remove_company_redirector accesslobby-step-up
    fi
    return 0
  fi
  ensure_company_flow accesslobby-company-first "$company_first_shape"
  ensure_company_flow accesslobby-company-after "$company_after_shape"
  for slug in "${company_slugs[@]}"; do
    # One company's outage must not stop everybody's deploy.
    if write_company_provider "$slug"; then
      company_ready+=("company-$slug")
    else
      echo "Company sign-in: $slug is not on, because its published sign-in settings could not be read or do not match" >&2
      if grep -Fxq "company-$slug,true" <<<"$company_present"; then
        kcadm_run update "identity-provider/instances/company-$slug" -r "$realm" -s enabled=false >/dev/null
      fi
    fi
  done
  ensure_company_redirector "$flow_alias"
  if [[ "$operator_mfa" == true ]]; then ensure_company_redirector accesslobby-step-up; fi
}

# The sign-in service may still be starting. Asking again costs a shared session
# almost nothing, so it asks more often than when each try starts Java.
ready=false
ready_wait=2
if [[ -f "$kcadm_session/on" ]]; then ready_wait=0.5; fi
ready_deadline=$((SECONDS + 240))
while (( SECONDS < ready_deadline )); do
  if kcadm_run config credentials \
      --server "$server" \
      --realm master \
      --user "$IAM_ADMIN_USERNAME" \
      --password "$IAM_ADMIN_PASSWORD" >/dev/null 2>&1 && \
     kcadm_run get "realms/$realm" >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep "$ready_wait"
done

if [[ "$ready" != true ]]; then
  echo "Keycloak realm $realm was not ready for reconciliation" >&2
  exit 1
fi

require_own_authentication
if [[ "$verify_email" == true ]]; then require_mail_settings; fi
require_supported_browser_binding >/dev/null
reconcile_password_reset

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
  -s registrationEmailAsUsername=true \
  -s duplicateEmailsAllowed=false \
  -s bruteForceProtected=true \
  -s "passwordPolicy=\"$password_policy\"" \
  -s eventsEnabled=true \
  -s "eventsExpiration=$events_expiration" \
  -s adminEventsEnabled=true \
  -s adminEventsDetailsEnabled=false \
  -s "attributes.\"adminEventsExpiration\"=$admin_events_expiration" \
  -s "attributes.\"actionTokenGeneratedByUserLifespan.verify-email\"=$verify_link_lifespan" \
  -s "accessTokenLifespan=$access_token_lifespan" \
  -s "accessCodeLifespanUserAction=$setup_step_lifespan" \
  -s revokeRefreshToken=true \
  -s refreshTokenMaxReuse=0 \
  -s rememberMe=true \
  -s "ssoSessionIdleTimeoutRememberMe=$remembered_session" \
  -s "ssoSessionMaxLifespanRememberMe=$remembered_session" \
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

ensure_one_name
ensure_sign_in_methods
ensure_sign_in_checks

settings=$(kcadm_run get "realms/$realm" \
  --fields realm,displayName,displayNameHtml,loginTheme,emailTheme,registrationAllowed,verifyEmail,resetPasswordAllowed,loginWithEmailAllowed,registrationEmailAsUsername,duplicateEmailsAllowed,bruteForceProtected,passwordPolicy,eventsEnabled,eventsExpiration,adminEventsEnabled,adminEventsDetailsEnabled,accessTokenLifespan,accessCodeLifespanUserAction,revokeRefreshToken,refreshTokenMaxReuse,rememberMe,ssoSessionIdleTimeoutRememberMe,ssoSessionMaxLifespanRememberMe,browserFlow,otpPolicyType,otpPolicyAlgorithm,otpPolicyDigits,otpPolicyPeriod,otpPolicyLookAheadWindow,otpPolicyCodeReusable,webAuthnPolicyRpEntityName,webAuthnPolicyRpId,webAuthnPolicyPasswordlessRpEntityName,webAuthnPolicyPasswordlessRpId,webAuthnPolicyPasswordlessUserVerificationRequirement,webAuthnPolicyPasswordlessResidentKey,webAuthnPolicyPasswordlessPasskeysEnabled,webAuthnPolicyPasswordlessMediation)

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
expect_boolean registrationEmailAsUsername true
expect_boolean duplicateEmailsAllowed false
expect_boolean bruteForceProtected true
expect_string passwordPolicy "$password_policy"
expect_boolean eventsEnabled true
expect_integer eventsExpiration "$events_expiration"
expect_boolean adminEventsEnabled true
expect_boolean adminEventsDetailsEnabled false
expect_integer accessTokenLifespan "$access_token_lifespan"
expect_integer accessCodeLifespanUserAction "$setup_step_lifespan"
expect_boolean revokeRefreshToken true
expect_integer refreshTokenMaxReuse 0
expect_boolean rememberMe true
expect_integer ssoSessionIdleTimeoutRememberMe "$remembered_session"
expect_integer ssoSessionMaxLifespanRememberMe "$remembered_session"
require_verify_link_lifespan
require_admin_events_expiration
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
confirmed_email_step_on() {
  grep -Eq '"enabled"[[:space:]]*:[[:space:]]*true' <<<"$1" &&
    grep -Eq '"defaultAction"[[:space:]]*:[[:space:]]*false' <<<"$1" &&
    grep -Eq '"verifyEmail"[[:space:]]*:[[:space:]]*"true"' <<<"$1"
}
require_confirmed_email_changes() {
  local action=authentication/required-actions/UPDATE_EMAIL document
  # Already on: no write, so this run's other reads stay valid.
  if document=$(kcadm_run get "$action" -r "$realm" 2>/dev/null) && confirmed_email_step_on "$document"; then
    return 0
  fi
  if ! kcadm_run update "$action" -r "$realm" -s enabled=true -s defaultAction=false \
      -s 'config.verifyEmail=true' >/dev/null 2>&1 ||
     ! document=$(kcadm_run get "$action" -r "$realm" 2>/dev/null) ||
     ! confirmed_email_step_on "$document"; then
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

# The engine's own apps return people to exact addresses only. It makes them with
# "/*" at the end. These are the account pages it has; the last app is its
# administration page, which administrators use in their own realm, not here.
account_page="/realms/$realm/account"
own_app_addresses() {
  case "$1" in
    account) printf '["%s/"]' "$account_page" ;;
    account-console) printf '["%s","%s/"' "$account_page" "$account_page"
      printf ',"%s/%s"' "$account_page" account-security/device-activity "$account_page" account-security/linked-accounts \
        "$account_page" account-security/signing-in "$account_page" applications "$account_page" groups "$account_page" organizations
      printf ']' ;;
    security-admin-console) printf '[]' ;;
  esac
}

# Prints "same", "missing" or the app's ID when its addresses differ. The engine
# keeps no order, so this compares the number of addresses and then each one.
own_app_state() {
  local rows=$1 wanted=$2 app=$3 found address
  if [[ "$rows" != *"\"clientId\":\"$app\""* ]]; then echo missing; return; fi
  if [[ ! "$rows" =~ \"id\":\"([A-Za-z0-9-]+)\",\"clientId\":\"$app\",\"redirectUris\":\[([^]]*)\] ]]; then echo unreadable; return; fi
  local id="${BASH_REMATCH[1]}"; found="${BASH_REMATCH[2]}"
  wanted=${wanted#[}; wanted=${wanted%]}
  if (( ${#found} == ${#wanted} )); then
    local IFS=,
    for address in $wanted; do [[ ",$found," == *",$address,"* ]] || { echo "$id"; return; }; done
    echo same; return
  fi
  echo "$id"
}

require_exact_addresses() {
  local rows app state wanted changed=false
  if ! rows=$(kcadm_run get clients -r "$realm" --fields id,clientId,redirectUris 2>/dev/null); then
    echo 'Could not read the registered apps' >&2
    exit 1
  fi
  rows=${rows//[[:space:]]/}
  for app in account account-console security-admin-console; do
    wanted=$(own_app_addresses "$app"); state=$(own_app_state "$rows" "$wanted" "$app")
    case "$state" in
      same|missing) continue ;;
      unreadable) echo "Could not read the addresses of $app" >&2; exit 1 ;;
    esac
    kcadm_run update "clients/$state" -r "$realm" -s "redirectUris=$wanted" >/dev/null
    changed=true
  done
  if [[ "$changed" == false ]]; then return 0; fi
  rows=$(kcadm_run get clients -r "$realm" --fields id,clientId,redirectUris 2>/dev/null) || rows=""
  rows=${rows//[[:space:]]/}
  for app in account account-console security-admin-console; do
    state=$(own_app_state "$rows" "$(own_app_addresses "$app")" "$app")
    if [[ "$state" != same && ! ( "$state" == missing && -n "$rows" ) ]]; then
      echo "Realm reconciliation mismatch for the exact addresses of $app" >&2
      exit 1
    fi
  done
}

require_exact_addresses

# People enter a password only on the sign-in page, where every second step and
# attempt limit applies. No app in this realm may take one directly. The engine
# makes its admin-cli app with that switched on; the administrators' realm keeps its own.
read_password_apps() {
  local rows line id="" direct=""
  if ! rows=$(kcadm_run get clients -r "$realm" --fields id,directAccessGrantsEnabled 2>/dev/null); then
    echo 'Could not read the registered apps' >&2
    exit 1
  fi
  password_apps=()
  while IFS= read -r line; do
    if [[ "$line" =~ \"id\"[[:space:]]*:[[:space:]]*\"([A-Za-z0-9-]+)\" ]]; then id="${BASH_REMATCH[1]}"; fi
    if [[ "$line" =~ \"directAccessGrantsEnabled\"[[:space:]]*:[[:space:]]*(true|false) ]]; then direct="${BASH_REMATCH[1]}"; fi
    if [[ "$line" == *'}'* ]]; then
      if [[ -n "$id" && "$direct" == true ]]; then password_apps+=("$id"); fi
      id="" direct=""
    fi
  done <<<"$rows"
}

require_sign_in_page() {
  local app
  read_password_apps
  if (( ${#password_apps[@]} == 0 )); then return 0; fi
  for app in "${password_apps[@]}"; do
    kcadm_run update "clients/$app" -r "$realm" -s directAccessGrantsEnabled=false >/dev/null
  done
  read_password_apps
  if (( ${#password_apps[@]} > 0 )); then
    echo 'Realm reconciliation mismatch for direct passwords; expected no app to take one' >&2
    exit 1
  fi
}

require_sign_in_page

# Sign-in methods for connected apps (ADR 035 part 2). Each app's tokens carry the
# standard "amr" claim (RFC 8176): "pwd" after the password, "otp" after an
# authenticator-app or recovery code, and "hwk" after a security key, so an app
# can remind a person whose two-step sign-in is off. The engine names a method only when its step carries a reference value,
# and drops it once older than the reference's maximum age, so the age equals the
# longest sign-in (SES-004). Only the two steps' references change; the flow
# itself, and who is asked for a code, stay as they are. Step settings need
# realm-unique names, so each carries its step's ID prefix. Checked on Keycloak
# 26.8.2: the claim keeps "otp" when a person enters another app through an
# existing sign-in.
sign_in_scope=accesslobby-sign-in-methods
reference_age=$remembered_session

read_sign_in_steps() {
  local rows line id="" provider="" config=""
  if ! rows=$(kcadm_run get "authentication/flows/$browser_flow/executions" -r "$realm" 2>/dev/null); then
    echo 'Could not read the sign-in flow' >&2
    exit 1
  fi
  pwd_step="" pwd_config="" pwd_steps=0 otp_step="" otp_config="" otp_steps=0
  key_step="" key_config="" key_steps=0 code_step="" code_config="" code_steps=0
  while IFS= read -r line; do
    if [[ "$line" =~ \"id\"[[:space:]]*:[[:space:]]*\"([A-Za-z0-9-]+)\" ]]; then id="${BASH_REMATCH[1]}"; fi
    if [[ "$line" =~ \"providerId\"[[:space:]]*:[[:space:]]*\"([A-Za-z0-9-]+)\" ]]; then provider="${BASH_REMATCH[1]}"; fi
    if [[ "$line" =~ \"authenticationConfig\"[[:space:]]*:[[:space:]]*\"([A-Za-z0-9-]+)\" ]]; then config="${BASH_REMATCH[1]}"; fi
    if [[ "$line" == *'}'* ]]; then
      case "$provider" in
        auth-username-password-form) pwd_step="$id" pwd_config="$config" pwd_steps=$((pwd_steps + 1)) ;;
        auth-otp-form) otp_step="$id" otp_config="$config" otp_steps=$((otp_steps + 1)) ;;
        webauthn-authenticator) key_step="$id" key_config="$config" key_steps=$((key_steps + 1)) ;;
        auth-recovery-authn-code-form) code_step="$id" code_config="$config" code_steps=$((code_steps + 1)) ;;
      esac
      id="" provider="" config=""
    fi
  done <<<"$rows"
  # A step that is missing (an unusual or rolled-back flow) gets no reference:
  # apps then see no claim and show no reminder. Two of one kind is ambiguous.
  if (( pwd_steps > 1 || otp_steps > 1 || key_steps > 1 || code_steps > 1 )); then
    echo "The sign-in flow must have at most one step of each kind (password, authenticator code, security key, recovery code)" >&2
    exit 1
  fi
}

reference_is() {
  local config="$1" value="$2" document
  [[ -n "$config" ]] || return 1
  document=$(kcadm_run get "authentication/config/$config" -r "$realm" 2>/dev/null) || return 1
  grep -Eq "\"default\.reference\.value\"[[:space:]]*:[[:space:]]*\"$value\"" <<<"$document" &&
    grep -Eq "\"default\.reference\.maxAge\"[[:space:]]*:[[:space:]]*\"$reference_age\"" <<<"$document"
}

set_reference() {
  local step="$1" config="$2" value="$3"
  local settings="\"config\":{\"default.reference.value\":\"$value\",\"default.reference.maxAge\":\"$reference_age\"}"
  if reference_is "$config" "$value"; then return 0; fi
  if [[ -z "$config" ]]; then
    kcadm_run create "authentication/executions/$step/config" -r "$realm" \
      -b "{\"alias\":\"accesslobby-amr-$value-${step:0:8}\",$settings}" >/dev/null
  else
    kcadm_run update "authentication/config/$config" -r "$realm" -n \
      -b "{\"id\":\"$config\",\"alias\":\"accesslobby-amr-$value-${step:0:8}\",$settings}" >/dev/null
  fi
  sign_in_changes=$((sign_in_changes + 1))
}

reconcile_sign_in_references() {
  local flows
  if ! flows=$(kcadm_run get "realms/$realm" --fields browserFlow 2>/dev/null); then
    echo 'Could not read the sign-in flow binding' >&2
    exit 1
  fi
  browser_flow=browser
  if [[ "$flows" =~ \"browserFlow\"[[:space:]]*:[[:space:]]*\"([A-Za-z0-9\ ._-]+)\" ]]; then browser_flow="${BASH_REMATCH[1]}"; fi
  browser_flow="${browser_flow// /%20}"
  read_sign_in_steps
  if (( pwd_steps == 0 )); then
    echo 'Warning: the sign-in flow has no password step, so apps get no sign-in methods claim' >&2
    return 0
  fi
  set_reference "$pwd_step" "$pwd_config" pwd
  if (( otp_steps == 1 )); then set_reference "$otp_step" "$otp_config" otp; fi
  if (( key_steps == 1 )); then set_reference "$key_step" "$key_config" hwk; fi
  if (( code_steps == 1 )); then set_reference "$code_step" "$code_config" otp; fi
  read_sign_in_steps
  if ! reference_is "$pwd_config" pwd || { (( otp_steps == 1 )) && ! reference_is "$otp_config" otp; } ||
      { (( key_steps == 1 )) && ! reference_is "$key_config" hwk; } || { (( code_steps == 1 )) && ! reference_is "$code_config" otp; }; then
    echo 'Realm reconciliation mismatch for sign-in method references; expected pwd, otp and hwk' >&2
    exit 1
  fi
}

read_sign_in_scope() {
  local rows line id="" name=""
  if ! rows=$(kcadm_run get client-scopes -r "$realm" --fields id,name 2>/dev/null); then
    echo 'Could not read the client scopes' >&2
    exit 1
  fi
  scope_id=""
  while IFS= read -r line; do
    if [[ "$line" =~ \"id\"[[:space:]]*:[[:space:]]*\"([A-Za-z0-9-]+)\" ]]; then id="${BASH_REMATCH[1]}"; fi
    if [[ "$line" =~ \"name\"[[:space:]]*:[[:space:]]*\"([^\"]+)\" ]]; then name="${BASH_REMATCH[1]}"; fi
    if [[ "$line" == *'}'* ]]; then
      if [[ "$name" == "$sign_in_scope" ]]; then scope_id="$id"; fi
      id="" name=""
    fi
  done <<<"$rows"
}

scope_has_amr_mapper() {
  local document
  document=$(kcadm_run get "client-scopes/$scope_id/protocol-mappers/models" -r "$realm" 2>/dev/null) || return 1
  grep -Eq '"protocolMapper"[[:space:]]*:[[:space:]]*"oidc-amr-mapper"' <<<"$document" &&
    grep -Eq '"id\.token\.claim"[[:space:]]*:[[:space:]]*"true"' <<<"$document"
}

# Every app that signs people in, except the website and the engine's own clients.
read_sign_in_apps() {
  local rows line id="" client="" flow=""
  if ! rows=$(kcadm_run get clients -r "$realm" --fields id,clientId,standardFlowEnabled 2>/dev/null); then
    echo 'Could not read the registered apps' >&2
    exit 1
  fi
  sign_in_apps=()
  while IFS= read -r line; do
    if [[ "$line" =~ \"id\"[[:space:]]*:[[:space:]]*\"([A-Za-z0-9-]+)\" ]]; then id="${BASH_REMATCH[1]}"; fi
    if [[ "$line" =~ \"clientId\"[[:space:]]*:[[:space:]]*\"([^\"]+)\" ]]; then client="${BASH_REMATCH[1]}"; fi
    if [[ "$line" =~ \"standardFlowEnabled\"[[:space:]]*:[[:space:]]*(true|false) ]]; then flow="${BASH_REMATCH[1]}"; fi
    if [[ "$line" == *'}'* ]]; then
      case "$client" in
        accesslobby-web|accesslobby-api|account|account-console|admin-cli|broker|realm-management|security-admin-console) ;;
        *) if [[ -n "$id" && "$flow" == true ]]; then sign_in_apps+=("$id"); fi ;;
      esac
      id="" client="" flow=""
    fi
  done <<<"$rows"
}

has_sign_in_scope() {
  local document
  document=$(kcadm_run get "$1" -r "$realm" 2>/dev/null) || return 1
  grep -Fq "\"$scope_id\"" <<<"$document"
}

reconcile_sign_in_scope() {
  local app mapper='{"name":"sign-in methods (amr)","protocol":"openid-connect","protocolMapper":"oidc-amr-mapper","config":{"id.token.claim":"true","access.token.claim":"true","introspection.token.claim":"true","userinfo.token.claim":"false"}}'
  read_sign_in_scope
  if [[ -z "$scope_id" ]]; then
    kcadm_run create client-scopes -r "$realm" \
      -b "{\"name\":\"$sign_in_scope\",\"description\":\"How a person signed in (amr), for apps' two-step reminders (ADR 035)\",\"protocol\":\"openid-connect\",\"attributes\":{\"include.in.token.scope\":\"false\",\"display.on.consent.screen\":\"false\"}}" >/dev/null
    sign_in_changes=$((sign_in_changes + 1))
    read_sign_in_scope
    if [[ -z "$scope_id" ]]; then
      echo 'Realm reconciliation mismatch for the sign-in methods scope; it was not created' >&2
      exit 1
    fi
  fi
  if ! scope_has_amr_mapper; then
    kcadm_run create "client-scopes/$scope_id/protocol-mappers/models" -r "$realm" -b "$mapper" >/dev/null
    sign_in_changes=$((sign_in_changes + 1))
  fi
  if ! has_sign_in_scope default-default-client-scopes; then
    kcadm_run update "default-default-client-scopes/$scope_id" -r "$realm" -n -b '{}' >/dev/null
    sign_in_changes=$((sign_in_changes + 1))
  fi
  read_sign_in_apps
  for app in "${sign_in_apps[@]}"; do
    if ! has_sign_in_scope "clients/$app/default-client-scopes"; then
      kcadm_run update "clients/$app/default-client-scopes/$scope_id" -r "$realm" -n -b '{}' >/dev/null
      sign_in_changes=$((sign_in_changes + 1))
    fi
  done
  local missing=0
  scope_has_amr_mapper || missing=1
  has_sign_in_scope default-default-client-scopes || missing=1
  for app in "${sign_in_apps[@]}"; do has_sign_in_scope "clients/$app/default-client-scopes" || missing=1; done
  if (( missing )); then
    echo 'Realm reconciliation mismatch for the sign-in methods claim; expected every app to carry it' >&2
    exit 1
  fi
}

sign_in_changes=0
reconcile_sign_in_references
reconcile_sign_in_scope
ensure_operator_step_up
# After every sign-in flow exists; then nothing but approved companies may be there.
reconcile_company_sign_in
require_own_authentication
require_only_approved_companies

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
      if [[ -n "$id" && -n "$name" && "$name" != "$id" && "$id" != accesslobby-web && "$id" != accesslobby-api && "$id" != accesslobby-activation-worker && "$id" != accesslobby-external ]]; then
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
# secret comes from the file the migration job made, which only this job and the
# worker read (ACT-002). With no secret the account is switched off, so
# ACTIVATION_WORKER_ENABLED=false and a redeploy revoke it.
worker_client=accesslobby-activation-worker
worker_roles=(manage-clients manage-realm query-clients view-clients)
worker_secret="${ACTIVATION_WORKER_CLIENT_SECRET:-}"
if [[ -z "$worker_secret" && -n "${ACTIVATION_WORKER_SECRET_FILE:-}" && -e "$ACTIVATION_WORKER_SECRET_FILE" ]]; then
  worker_secret=$(<"$ACTIVATION_WORKER_SECRET_FILE")
  if [[ -z "$worker_secret" ]]; then
    echo 'The activation worker secret file is empty' >&2
    exit 1
  fi
fi

json_id() {
  local pattern='"id"[[:space:]]*:[[:space:]]*"([A-Za-z0-9-]+)"'
  if [[ "$1" =~ $pattern ]]; then printf '%s' "${BASH_REMATCH[1]}"; fi
}

# The internal ID of the client whose clientId is exactly $1, or nothing.
# Fails when the client list cannot be read.
# It reads the same client list as read_wide_apps, so between writes the
# lookups share one read instead of one each.
client_uuid() {
  local rows line id="" client=""
  rows=$(kcadm_run get clients -r "$realm" --fields id,clientId,standardFlowEnabled,fullScopeAllowed 2>/dev/null) || return 1
  while IFS= read -r line; do
    if [[ "$line" =~ \"id\"[[:space:]]*:[[:space:]]*\"([A-Za-z0-9-]+)\" ]]; then id="${BASH_REMATCH[1]}"; fi
    if [[ "$line" =~ \"clientId\"[[:space:]]*:[[:space:]]*\"([^\"]+)\" ]]; then client="${BASH_REMATCH[1]}"; fi
    if [[ "$line" == *'}'* ]]; then
      if [[ "$client" == "$1" && -n "$id" ]]; then printf '%s' "$id"; return 0; fi
      id="" client=""
    fi
  done <<<"$rows"
}

# True when $1 (role names as kcadm prints them) is exactly the worker's roles.
worker_roles_exact() {
  local role
  for role in "${worker_roles[@]}"; do
    grep -Eq "\"name\"[[:space:]]*:[[:space:]]*\"$role\"" <<<"$1" || return 1
  done
  (( $(grep -Ec '"name"' <<<"$1") == ${#worker_roles[@]} ))
}

# True when the worker account $1 already holds exactly what the full path
# below would write: the same settings and secret, and exactly its roles as
# both service-account roles and scope. Then an ordinary deploy reads five
# times instead of writing three times and reading again. Anything else, or
# any doubt, takes the full path. The client document holds the secret, so it
# is read live and never kept in this run's copies.
activation_worker_converged() {
  local document field scopes scope management account
  document=$(kcadm_live get "clients/$1" -r "$realm" 2>/dev/null) || return 1
  [[ "$document" == *"\"secret\" : \"$worker_secret\","* ]] || return 1
  for field in '"clientId" : "accesslobby-activation-worker",' '"name" : "AccessLobby activation worker",' \
      '"enabled" : true,' '"clientAuthenticatorType" : "client-secret",' '"publicClient" : false,' \
      '"standardFlowEnabled" : false,' '"implicitFlowEnabled" : false,' '"directAccessGrantsEnabled" : false,' \
      '"serviceAccountsEnabled" : true,' '"protocol" : "openid-connect",' '"fullScopeAllowed" : false,' \
      '"access.token.lifespan" : "120"' '"use.refresh.tokens" : "false"' \
      '"client_credentials.use_refresh_token" : "false"' '"optionalClientScopes" : [ ]'; do
    [[ "$document" == *"$field"* ]] || return 1
  done
  # The engine adds service_account to the two scopes the full path sets.
  [[ "$document" =~ \"defaultClientScopes\"\ :\ \[([^]]*)\] ]] || return 1
  scopes=${BASH_REMATCH[1]}
  [[ "$scopes" == *'"roles"'* && "$scopes" == *'"kc-admin-api"'* ]] || return 1
  for scope in ${scopes//,/ }; do
    case "$scope" in '"roles"'|'"kc-admin-api"'|'"service_account"') ;; *) return 1 ;; esac
  done
  management=$(client_uuid realm-management) && [[ -n "$management" ]] || return 1
  account=$(json_id "$(kcadm_run get "clients/$1/service-account-user" -r "$realm" --fields id)") && [[ -n "$account" ]] || return 1
  worker_roles_exact "$(kcadm_run get "users/$account/role-mappings/clients/$management" -r "$realm" --fields name)" || return 1
  worker_roles_exact "$(kcadm_run get "clients/$1/scope-mappings/clients/$management" -r "$realm" --fields name)"
}

reconcile_activation_worker() {
  local client_id management account role roles_json="" assigned name representation
  if [[ -n "$worker_secret" && ! "$worker_secret" =~ ^[A-Za-z0-9._~-]{32,256}$ ]]; then
    echo 'The activation worker secret must be 32 to 256 URL-safe characters' >&2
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
  if [[ -n "$client_id" ]] && activation_worker_converged "$client_id"; then
    echo 'Activation worker account: on'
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

# EXT-003: the one client of the sign-in service for outside companies' apps.
# People sign in here as always; that service then gives each company its own
# private ID. Outside apps themselves never get a client in this realm. It holds
# no secret: it proves each sign-in with PKCE, and only its exact address works.
# It learns the name and email address only, never roles, and gets no lasting token.
outside_client=accesslobby-external
reconcile_outside_sign_in() {
  local client_id representation
  if ! client_id=$(client_uuid "$outside_client"); then
    echo 'Could not read the outside sign-in client' >&2
    exit 1
  fi
  if [[ "$outside_apps" != true ]]; then
    if [[ -n "$client_id" ]]; then
      kcadm_run update "clients/$client_id" -r "$realm" -s enabled=false >/dev/null
      echo 'Outside sign-in client: off'
    else
      echo 'Outside sign-in client: not set up'
    fi
    return 0
  fi
  representation="$kcadm_config_dir/outside-client.json"
  printf '{"clientId":"%s","name":"AccessLobby for outside apps","enabled":true,"protocol":"openid-connect","publicClient":true,"standardFlowEnabled":true,"implicitFlowEnabled":false,"directAccessGrantsEnabled":false,"serviceAccountsEnabled":false,"consentRequired":false,"fullScopeAllowed":false,"defaultClientScopes":["basic","acr","profile","email"],"optionalClientScopes":[],"redirectUris":["%s/signed-in"],"webOrigins":[],"attributes":{"pkce.code.challenge.method":"S256","backchannel.logout.url":"%s/accesslobby-signed-out","backchannel.logout.session.required":"true","use.refresh.tokens":"false","access.token.lifespan":"60","oauth2.device.authorization.grant.enabled":"false","oidc.ciba.grant.enabled":"false"}}' \
    "$outside_client" "$outside_origin" "$outside_origin" >"$representation"
  if [[ -z "$client_id" ]]; then
    kcadm_run create clients -r "$realm" -f "$representation" >/dev/null
  else
    kcadm_run update "clients/$client_id" -r "$realm" -f "$representation" >/dev/null
  fi
  rm -f -- "$representation"
  echo "Outside sign-in client: on for $outside_origin"
}

reconcile_outside_sign_in

echo "Realm reconciled: theme=$login_theme registration=$registration verify_email=$verify_email reset_password=$reset_password access_token_lifespan=$access_token_lifespan refresh_token_rotation=true remembered_session=$remembered_session sign_in_flow=$wanted_binding optional_sign_in_methods=$sign_in_methods company_sign_in=${#company_ready[@]} terms_required=$terms_required confirmed_email_changes=true app_tokens=limited apps_changed=$limited_apps sign_in_methods=amr sign_in_changes=$sign_in_changes operator_mfa=$operator_mfa password_reset=sign_in_again password_policy=set events_days=$((events_expiration / 86400)) admin_events=true admin_events_days=$((admin_events_expiration / 86400)) outside_apps=$outside_apps new_browser_code=$new_browser_code second_step_required=$second_step_required sign_in_check_accounts=$sign_in_check_accounts_result"
