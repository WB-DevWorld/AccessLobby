#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C

# Read-only build fence. Check the complete directory shape before hashing,
# so a substituted link plus an extra unchecked package cannot reach APT.
test "$#" -eq 2 || { echo 'runtime_deb_arguments_required' >&2; exit 1; }
checksums=$1
debs=$2
test -f "$checksums" && test ! -L "$checksums"
test -d "$debs" && test ! -L "$debs"
test "$(wc -l < "$checksums")" = 117 || { echo 'runtime_deb_manifest_count_mismatch' >&2; exit 1; }
test "$(find "$debs" -mindepth 1 -maxdepth 1 | wc -l)" = 117 \
    || { echo 'runtime_deb_entry_count_mismatch' >&2; exit 1; }
test "$(find "$debs" -mindepth 1 -maxdepth 1 -type f -name '*.deb' | wc -l)" = 117 \
    || { echo 'runtime_deb_regular_files_required' >&2; exit 1; }
cd "$debs"
sha256sum --strict --check "$checksums"
