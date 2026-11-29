#!/usr/bin/env bash
set -euo pipefail
test "$#" -gt 0 || { echo 'runtime_library_roots_required' >&2; exit 1; }
for root in "$@"; do
    case "$root" in /*) ;; *) echo 'runtime_library_root_invalid' >&2; exit 1 ;; esac
done
# -H follows the explicit /lib usrmerge alias. Any inspection error is a refusal,
# including an unreadable subtree that contained no observable matching file.
if ! observed=$(find -H "$@" \( -name 'libsqlite3.so*' -o -name 'libsoftokn3.so*' -o -name 'libnss3.so*' \) -print -quit 2>/dev/null); then
    echo 'runtime_library_inventory_unavailable' >&2; exit 1;
fi
if test -n "$observed"; then
    echo 'unselected_sqlite_or_mozilla_nss_library_present' >&2; exit 1;
fi
