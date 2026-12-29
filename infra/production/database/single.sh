#!/usr/bin/env bash
# Starts one database of compose.dokploy.yaml, where AccessLobby runs on a single server.
# Without ARCHIVE_S3_PREFIX this is exactly PostgreSQL's own start. With it, every change
# also goes to storage in another region (archive.sh, HOST-005), which needs DATABASE_IMAGE.
set -euo pipefail

if [[ -z "${ARCHIVE_S3_PREFIX:-}" ]]; then exec docker-entrypoint.sh postgres; fi
command -v wal-g >/dev/null || { echo 'database start: the archive needs DATABASE_IMAGE, our own database image' >&2; exit 1; }
# A copy of its own: a new release replaces the mounted folder, and a container that
# keeps running then no longer sees the files in it.
install -m 0755 /opt/accesslobby/archive.sh /usr/local/bin/archive
archive check
# The daily full copy.
gosu postgres archive keep &
exec docker-entrypoint.sh postgres -c archive_mode=on -c archive_timeout=5min -c 'archive_command=archive push "%p"'
