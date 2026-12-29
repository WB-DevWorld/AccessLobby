#!/bin/sh
# Two gateways count beside each other on two application servers. With
# API_COPIES=2 each takes half of every rate in default.conf, so over time they
# allow together what one does. The bursts stay whole: they let a few people
# behind one address sign in at the same moment. Runs before NGINX at every
# start, always from the original file, so a restart never divides twice.
set -eu
copies="${API_COPIES:-1}"
case "$copies" in [1-9]) ;; *) echo "API_COPIES must be 1 to 9" >&2; exit 1 ;; esac
# One gateway keeps the file as it is. It may not even be writable: the holding page brings its own.
[ "$copies" != 1 ] || exit 0
file="${1:-/etc/nginx/conf.d/default.conf}"
original="$file.original"
[ -f "$original" ] || cp "$file" "$original"
# NGINX refuses a rate of 0.
awk -v copies="$copies" '
/^[ \t]*limit_req_zone / && match($0, /rate=[0-9]+/) {
    share = int(substr($0, RSTART + 5, RLENGTH - 5) / copies)
    $0 = substr($0, 1, RSTART + 4) (share < 1 ? 1 : share) substr($0, RSTART + RLENGTH)
}
{ print }' "$original" > "$file"
