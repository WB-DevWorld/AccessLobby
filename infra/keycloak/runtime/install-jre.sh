#!/usr/bin/env bash
set -euo pipefail
umask 022

test "$#" -eq 2 || { echo 'jre_install_arguments_required' >&2; exit 1; }
archive=$1
destination=$2
test -f "$archive" && test ! -L "$archive" || { echo 'jre_input_not_regular' >&2; exit 1; }
test "$(stat -c '%s' "$archive")" = 52190567 || { echo 'jre_input_size_mismatch' >&2; exit 1; }
actual=$(sha256sum "$archive")
test "${actual%% *}" = 18f44fab9065217f3ba61d0eef8a7b5f3c3713aa7293001b0d4ac10ede3850f0 || {
    echo 'jre_input_checksum_mismatch' >&2; exit 1;
}
test ! -e "$destination" && test ! -L "$destination" || { echo 'jre_destination_exists' >&2; exit 1; }
mkdir -p "$destination"
# This exact, checksum-bound vendor archive is also inspected by install_jre.py and its
# traversal/link/type tests. A different archive requires a newly reviewed input lock.
tar --extract --gzip --file "$archive" --directory "$destination" --strip-components=1 \
    --no-same-owner --no-same-permissions
test -x "$destination/bin/java"
test -f "$destination/lib/server/libjvm.so"
grep -Fxq 'JAVA_RUNTIME_VERSION="21.0.13.1+2-LTS"' "$destination/release"
grep -Fxq 'OS_ARCH="x86_64"' "$destination/release"
store=$(sha256sum "$destination/lib/security/cacerts")
test "${store%% *}" = 868c92b50f99bcb97b1b84b87850a69623264972b3e18e868646a894535980a5
printf '%s\n' 'verified_vendor_jre_input'
