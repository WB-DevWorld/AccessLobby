#!/usr/bin/env bash
set -euo pipefail
# The Docker RUN must also use --network=none. This refuses an accidentally
# connected build stage before APT, including interfaces with no default route.
if ! awk -F: '
    NR <= 2 {next}
    NF != 2 {bad = 1; next}
    {name = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", name); count++; if (name != "lo") bad = 1}
    END {exit (bad || count != 1)}
' /proc/net/dev 2>/dev/null; then
    echo 'runtime_package_network_not_offline' >&2
    exit 1
fi
