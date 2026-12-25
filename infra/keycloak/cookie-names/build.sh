#!/usr/bin/env bash
# Gives Keycloak's cookies names that start with "__Secure-". Builds the extension with the
# compiler of the image's own Java, and copies the three engine files that read cookies by
# name in the browser with the new names. Fails when an upgrade changes any of them.
# usage: build.sh <Keycloak folder> <source folder> <jar to write> <login theme's js folder>
set -euo pipefail
home=$1 source=$2 jar=$3 scripts=$4
work=$(mktemp -d); trap 'rm -rf -- "$work"' EXIT
mkdir "$work/engine" "$work/jar"
tool() { java -m "$@"; }
# Started this way the compiler does not expand "*" itself.
libraries=$(printf '%s:' "$home"/lib/lib/main/*.jar)
tool jdk.compiler/com.sun.tools.javac.Main -proc:none -nowarn -cp "$libraries" -d "$work/jar" "$source"/com/accesslobby/keycloak/*.java
cp -R "$source/META-INF" "$work/jar/"

# rename <engine library> <file in it> <where the copy goes> <cookies in the order they appear>
# The image has few tools, so this uses the shell itself. No engine cookie may be left over.
rename() {
  local library text name quote; library=$(echo "$home"/lib/lib/main/org.keycloak."$1"-[0-9]*.jar)
  (cd "$work/engine" && tool jdk.jartool/sun.tools.jar.Main --extract --file "$library" "$2")
  text=$(<"$work/engine/$2")
  for name in $4; do
    for quote in '"' "'"; do text=${text//"$quote$name$quote"/"${quote}__Secure-$name$quote"}; done
    [[ $text == *"__Secure-$name"* ]] || { echo "Keycloak no longer reads $name in $2; review it" >&2; exit 1; }
  done
  if [[ $text =~ [\"\'](KEYCLOAK_|KC_|AUTH_SESSION_ID) ]]; then echo "Keycloak reads another cookie in $2; review it" >&2; exit 1; fi
  mkdir -p "${3%/*}"
  printf '%s\n' "$text" >"$3"
}
iframe=org/keycloak/protocol/oidc/endpoints/login-status-iframe.ftl
rename keycloak-services "$iframe" "$work/jar/$iframe" KEYCLOAK_SESSION
rename keycloak-themes theme/base/login/resources/js/authChecker.js "$scripts/authChecker.js" 'KC_AUTH_SESSION_HASH KEYCLOAK_SESSION'
rename keycloak-themes theme/base/login/resources/js/passkeysConditionalAuth.js "$scripts/passkeysConditionalAuth.js" KC_AUTH_SESSION_HASH
tool jdk.jartool/sun.tools.jar.Main --create --file "$jar" --date 2026-01-01T00:00:00Z -C "$work/jar" .
