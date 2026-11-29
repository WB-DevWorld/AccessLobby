#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
umask 022

# Build-stage operation only. No repository update, network download, or live-host use.
test "$#" -eq 2 || { echo 'runtime_package_arguments_required' >&2; exit 1; }
inputs=$1
debs=$2
test "${ACCESSLOBBY_OWNED_RUNTIME_BUILD:-}" = 1
test "$(id -u)" = 0
test "$(dpkg --print-architecture)" = amd64
test -f /etc/os-release && grep -Eq '^VERSION_ID="?24\.04"?$' /etc/os-release
keyring=$(sha256sum /usr/share/keyrings/ubuntu-archive-keyring.gpg)
test "${keyring%% *}" = 80a36b0a6de2f69f49d2df75ef473ccde121e9e190b9ea01d20a4f63778d5c31
bash "$inputs/assert-offline-network.sh"
test -d "$debs" && test ! -L "$debs"
cd "$debs"
sha256sum --strict --check "$inputs/deb-files.sha256"
count=$(find . -maxdepth 1 -type f -name '*.deb' | wc -l)
test "$count" = 117
mapfile -t files < <(find "$debs" -maxdepth 1 -type f -name '*.deb' -print | sort)
# APT must acquire these local files to resolve their absolute dpkg paths.
# --no-download skips that callback, even for absolute file arguments. Kernel
# network isolation and the guard above prevent any remote fallback instead.
DEBIAN_FRONTEND=noninteractive /usr/bin/apt-get --yes --no-remove \
    --no-install-recommends install "${files[@]}"
actual=$(mktemp)
trap 'rm -f "$actual"' EXIT
dpkg-query --show --showformat='${Package}\t${Version}\t${Architecture}\t${db:Status-Status}\n' \
    | awk -F '\t' '$4 == "installed" {print $1 "\t" $2 "\t" $3}' | sort > "$actual"
cmp --silent "$inputs/expected-packages.tsv" "$actual" || { echo 'runtime_package_inventory_mismatch' >&2; exit 1; }
if awk -F '\t' '$1 ~ /^(libsqlite3|sqlite3|libnss3|gnupg|gpg|curl|wget|python3|binutils)(-|$)/ || $1 == "gcc" || $1 ~ /^gcc-[0-9]+$/ {bad = 1} END {exit !bad}' "$actual"; then
    echo 'unselected_runtime_package_present' >&2; exit 1;
fi
install -d -m 0755 /opt/accesslobby-runtime
install -m 0444 "$actual" /opt/accesslobby-runtime/package-inventory.tsv
rm -rf /var/lib/apt/lists/*
printf '%s\n' 'verified_offline_runtime_packages'
