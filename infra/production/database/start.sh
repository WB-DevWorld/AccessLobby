#!/usr/bin/env bash
# Starts one copy of one production database (compose.production-database.yaml).
# Patroni decides whether it is the main database or the live copy, makes a new
# copy when the volume is empty, and changes the roles when a server is lost.
set -euo pipefail
umask 077

fail() { echo "database start: $1" >&2; exit 1; }
[[ "${NODE_NAME:-}" =~ ^server-[1-3]$ ]] || fail 'NODE_NAME must be server-1, server-2 or server-3'
[[ "${PATRONI_REPLICATION_PASSWORD:-}" =~ ^[0-9a-f]{32,}$ ]] || fail 'REPLICATION_PASSWORD must be hexadecimal, 32 characters or more'
source=/opt/private-tls run=/etc/accesslobby
for file in ca.crt server.crt server.key; do [[ -s "$source/$file" ]] || fail "missing TLS file $file"; done

# PostgreSQL refuses a key that others can read, and mounted files are readable.
install -d -o postgres -g postgres -m 0700 "$run" "$PGDATA"
install -o postgres -g postgres -m 0600 "$source"/{ca.crt,server.crt,server.key} "$run/"
install -d -o postgres -g postgres -m 0775 /var/run/postgresql
# A copy of its own: a new release replaces the mounted folder, and a container that
# keeps running then no longer sees the files in it.
install -m 0755 /opt/accesslobby/archive.sh /usr/local/bin/archive
archive check || fail 'the archive settings are not complete'
export PATRONI_NAME="$NODE_NAME" HOME=/var/lib/postgresql
# The daily full copy, when the archive is on.
gosu postgres archive keep &
exec gosu postgres patroni /opt/accesslobby/patroni.yml
