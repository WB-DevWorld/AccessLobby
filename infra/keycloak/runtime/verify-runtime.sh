#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C.UTF-8
umask 077

test "$(id -u)" = 1000
test "$(id -g)" = 0
test "${JAVA_HOME:-}" = /opt/java/openjdk
test "$(command -v java)" = /opt/java/openjdk/bin/java
test -x /bin/bash
test -x /opt/keycloak/bin/kc.sh
test -x /opt/keycloak/bin/kcadm.sh
test -w /opt/keycloak/data
test ! -e /opt/java/openjdk/bin/javac
for command in curl wget gcc cc gpg mvn python3; do
    if command -v "$command" >/dev/null 2>&1; then echo 'unselected_runtime_tool_present' >&2; exit 1; fi
done
bash /opt/accesslobby-runtime/check-native-libraries.sh /usr/lib /lib /opt/java
scratch=$(mktemp /opt/keycloak/data/.runtime-fence.XXXXXX)
stderr=$(mktemp)
trap 'rm -f "$scratch" "$stderr"' EXIT
if ! /opt/java/openjdk/bin/java -cp /opt/accesslobby-runtime RuntimeFence 2>"$stderr"; then
    # Java may echo JAVA_TOOL_OPTIONS; never forward that stream into qualification logs.
    echo 'runtime_component_probe_failed' >&2; exit 1;
fi
printf '%s\n' 'runtime_uid_data_scripts_and_omission_verified'
