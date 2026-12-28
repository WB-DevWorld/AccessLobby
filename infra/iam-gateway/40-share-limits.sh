#!/bin/sh
# Two gateways count beside each other on two application servers. With
# API_COPIES=2 each takes half of every limit in default.conf, so together they
# allow what one does. Runs before NGINX at every start, always from the
# original file, so a restart never divides twice.
set -eu
copies="${API_COPIES:-1}"
case "$copies" in [1-9]) ;; *) echo "API_COPIES must be 1 to 9" >&2; exit 1 ;; esac
file="${1:-/etc/nginx/conf.d/default.conf}"
original="$file.original"
[ -f "$original" ] || cp "$file" "$original"
# "burst=N" lets N+1 requests through at once. NGINX refuses a rate or burst of 0.
awk -v copies="$copies" '
function share(all) { all = int(all); return all < 1 ? 1 : all }
/^[ \t]*limit_req_zone / && match($0, /rate=[0-9]+/) {
    $0 = substr($0, 1, RSTART + 4) share(substr($0, RSTART + 5, RLENGTH - 5) / copies) substr($0, RSTART + RLENGTH)
}
/^[ \t]*limit_req / && match($0, /burst=[0-9]+/) {
    $0 = substr($0, 1, RSTART + 5) share((substr($0, RSTART + 6, RLENGTH - 6) + 1) / copies - 1) substr($0, RSTART + RLENGTH)
}
{ print }' "$original" > "$file"
