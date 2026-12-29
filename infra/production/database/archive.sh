#!/usr/bin/env bash
# Keeps every change of one database in storage in another region, and brings the
# database back as it was at a chosen minute (HOST-004). Runs inside a database
# container of compose.production-database.yaml, or on one server of
# compose.dokploy.yaml. Steps for a person:
# docs/runbooks/three-server-production.md, "Go back to a chosen minute".
#
#   archive status                          what is kept, and whether it is up to date
#   archive back '2026-12-24 21:05 UTC'     that minute as a second database beside the live one
#   archive back latest                     the last kept change, after losing every server
#   archive compare DATABASE                tables with another number of rows there than in the live one
#   archive use DATABASE                    make it the live one; the old one stays under another name
#   archive drop DATABASE                   delete a second database
#
# PostgreSQL, start.sh and single.sh use: push, fetch, keep, check.
set -euo pipefail
umask 077
if [[ $(id -u) == 0 ]]; then exec gosu postgres bash "$0" "$@"; fi

# On one server the database fills the whole volume, so work happens beside it (single.sh).
data=/var/lib/postgresql/data live=${ARCHIVE_LIVE:-$data/main} work=${ARCHIVE_WORK:-$data/go-back} gap=$data/archive-gap
# Patroni keeps its own PATRONI_ settings from PostgreSQL, and so from the commands PostgreSQL runs.
name=${DATABASE_NAME:?} owner=${ARCHIVE_USER:?} folder=${ARCHIVE_FOLDER:?}
# As much waiting WAL as an absent copy may hold back (max_slot_wal_keep_size): 256 files are 4 GB.
most_waiting=${ARCHIVE_MOST_WAITING:-256}
say() { echo "archive $folder: $1" >&2; }
fail() { say "$1"; exit 1; }

on() { [[ -n "${ARCHIVE_S3_PREFIX:-}" ]]; }

check() {
  on || return 0
  [[ "$ARCHIVE_S3_PREFIX" =~ ^[a-z0-9.-]+(/[A-Za-z0-9._-]+)+$ ]] || fail 'ARCHIVE_S3_PREFIX must be bucket/folder'
  [[ "${ARCHIVE_S3_ENDPOINT:-}" =~ ^https?://[A-Za-z0-9.:-]+$ ]] || fail 'ARCHIVE_S3_ENDPOINT must be an address'
  [[ "${ARCHIVE_ENCRYPTION_KEY:-}" =~ ^[0-9a-f]{64}$ ]] || fail 'ARCHIVE_ENCRYPTION_KEY must be 64 hexadecimal characters'
  [[ -n "${ARCHIVE_S3_REGION:-}" && -n "${ARCHIVE_S3_KEY_ID:-}" && -n "${ARCHIVE_S3_SECRET:-}" ]] || fail 'ARCHIVE_S3_REGION, ARCHIVE_S3_KEY_ID and ARCHIVE_S3_SECRET are needed too'
  [[ -z "${ARCHIVE_SIGNAL_URL:-}" || "$ARCHIVE_SIGNAL_URL" =~ ^https?://[A-Za-z0-9.:-]+/[A-Za-z0-9/_-]+$ ]] || fail 'ARCHIVE_SIGNAL_URL must be an address with a path'
}

# Each database cluster has a number of its own, made at its first start. As a folder it keeps a
# new installation from ever mixing with the one before it.
cluster() { echo "${ARCHIVE_CLUSTER:-$(pg_controldata -D "$live" | sed -n 's/^Database system identifier: *//p')}"; }

storage() {
  on || fail 'is switched off: ARCHIVE_S3_PREFIX is empty'
  export AWS_ENDPOINT="$ARCHIVE_S3_ENDPOINT" AWS_REGION="$ARCHIVE_S3_REGION" AWS_S3_FORCE_PATH_STYLE=true
  export AWS_ACCESS_KEY_ID="$ARCHIVE_S3_KEY_ID" AWS_SECRET_ACCESS_KEY="$ARCHIVE_S3_SECRET"
  # Encrypted before it leaves the server: the storage never sees a readable byte.
  export WALG_LIBSODIUM_KEY="$ARCHIVE_ENCRYPTION_KEY" WALG_LIBSODIUM_KEY_TRANSFORM=hex
  export WALG_COMPRESSION_METHOD=zstd WALG_PREVENT_WAL_OVERWRITE=true
  export PGDATA="$live" WALG_UPLOAD_CONCURRENCY=2 WALG_UPLOAD_DISK_CONCURRENCY=1 WALG_DOWNLOAD_CONCURRENCY=2
  export PGHOST=/var/run/postgresql PGUSER="$owner" PGDATABASE=postgres
  local number; number=$(cluster)
  [[ "$number" =~ ^[0-9]+$ ]] || fail 'the database has no number yet'
  export WALG_S3_PREFIX="s3://$ARCHIVE_S3_PREFIX/$folder/$number"
}

ask() { psql -h /var/run/postgresql -U "$owner" -d "${2:-postgres}" -v ON_ERROR_STOP=1 -qAtc "$1"; }
leading() { [[ $(ask 'SELECT pg_is_in_recovery()' 2>/dev/null) == f ]]; }

# PostgreSQL runs this for each full WAL file, on both servers, so a takeover leaves no hole.
push() {
  on || return 0
  storage
  timeout 60 wal-g wal-push "$1" && return 0
  local waiting; waiting=$(find "$live/pg_wal/archive_status" -name '*.ready' | wc -l)
  (( waiting > most_waiting )) || fail "could not store $1; $waiting files wait for another try"
  # A full disk would stop sign-in. The hole ends with the next full copy.
  touch "$gap"
  say "GAVE UP on $1: the storage has been away too long. Minutes from here to the next full copy are lost."
}

# An empty list when there are none yet, a failure when the storage does not answer.
copies() { timeout "${ARCHIVE_ANSWER_SECONDS:-30}" wal-g backup-list --detail --json 2>/dev/null; }

# Tells an outside watch that all is well. It warns the owner when this stops coming, so it
# also notices a server or a database that is gone. Never when the newest changes wait too long.
signal() {
  [[ -n "${ARCHIVE_SIGNAL_URL:-}" ]] || return 0
  if [[ -n $(find "$live/pg_wal/archive_status" -name '*.ready' -mmin +15 | head -n 1) ]]; then
    say 'changes have waited more than 15 minutes: no signal sent'
    return 0
  fi
  python3 -c 'import sys, urllib.request; urllib.request.urlopen(sys.stdin.read().strip(), timeout=10).close()' \
    <<<"$ARCHIVE_SIGNAL_URL-$folder" 2>/dev/null || say 'the signal could not be sent'
}

# A full copy each day from the main database. Every kept minute starts from one.
keep() {
  on || return 0
  local every=${ARCHIVE_CHECK_SECONDS:-600}
  while sleep "$every"; do
    leading || continue
    (
      storage
      kept=$(copies) || fail 'the storage does not answer'
      hole=''; [[ ! -e "$gap" ]] || hole=yes
      if [[ -z "$hole" ]] && python3 -c '
import datetime, json, sys
now = datetime.datetime.now(datetime.timezone.utc)
times = [datetime.datetime.fromisoformat(copy["finish_time"]) for copy in json.load(sys.stdin) or []]
sys.exit(not any(now - time < datetime.timedelta(hours=24) for time in times))' <<<"$kept"; then signal; exit 0; fi
      rm -f "$gap"
      if wal-g backup-push "$live" >"$data/archive-copy.log" 2>&1; then
        say 'made a full copy'
        # Eight daily copies: every minute of the last seven days, as long as the dumps are kept.
        wal-g delete retain FULL 8 --use-sentinel-time --confirm >>"$data/archive-copy.log" 2>&1 || say 'could not remove old copies'
        signal
      else
        [[ -z "$hole" ]] || touch "$gap"
        say "the full copy failed: $(tail -n 1 "$data/archive-copy.log")"
      fi
    ) || say 'the daily check failed'
  done
}

status() {
  storage
  local kept
  if kept=$(copies); then python3 -c '
import json, sys
copies = sorted(json.load(sys.stdin) or [], key=lambda copy: copy["finish_time"])
print("full copies:", len(copies), "| goes back to:", copies[0]["finish_time"] if copies else "nothing yet", "| newest full copy:", copies[-1]["finish_time"] if copies else "none")' <<<"$kept"
  else echo 'full copies: unknown, THE STORAGE DOES NOT ANSWER'; fi
  ask "SELECT 'last stored: ' || coalesce(last_archived_wal || ' at ' || last_archived_time, 'nothing yet') || ' | failed since the last start: ' || failed_count || coalesce(', last at ' || last_failed_time, '') FROM pg_stat_archiver"
  echo "waiting: $(find "$live/pg_wal/archive_status" -name '*.ready' | wc -l) files$([[ -e "$gap" ]] && echo ' | HOLE: a new full copy is due')"
  echo "databases: $(ask 'SELECT string_agg(datname, $$ $$ ORDER BY datname) FROM pg_database WHERE NOT datistemplate')"
}

rows() { # rows of every table of one database, as "table count"
  psql -h "$1" -U "$owner" -d "$2" -v ON_ERROR_STOP=1 -qAtF ' ' -c "SELECT c.oid::regclass, (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM ' || c.oid::regclass, false, true, '')))[1]
    FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE c.relkind = 'r' AND s.nspname NOT IN ('pg_catalog', 'information_schema')" | LC_ALL=C sort
}

back() {
  storage
  leading || fail 'this is not the main copy: run it on the other server'
  local target='' made label stored kept
  if [[ "$1" == latest ]]; then
    made="${name}_at_latest"
  else
    # In UTC and nothing else, so nobody goes back to the wrong hour.
    [[ "$1" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9]{2}:[0-9]{2}(:[0-9]{2})?\ UTC$ ]] || fail "write the minute as '2026-12-24 21:05 UTC'"
    target=$(ask "SELECT to_char(timestamptz '$1' AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS+00')") || fail 'that minute does not exist'
    [[ $(ask "SELECT timestamptz '$target' < now()") == t ]] || fail 'that minute has not happened yet'
    made="${name}_at_$(tr -dc '0-9' <<<"${target%+00}")"
  fi
  [[ -z $(ask "SELECT 1 FROM pg_database WHERE datname = '$made'") ]] || fail "$made is there already: use or drop it first"
  # One at a time. Whatever a try that was cut off left behind goes away here.
  exec 9>"$work.lock"
  flock -n 9 || fail 'another try is running'
  rm -rf "$work"

  kept=$(copies) || fail 'the storage does not answer'
  label=$(TARGET="$target" python3 -c '
import datetime, json, os, sys
copies = sorted(json.load(sys.stdin) or [], key=lambda copy: copy["finish_time"])
when = datetime.datetime.fromisoformat
if os.environ["TARGET"]:
    copies = [copy for copy in copies if when(copy["finish_time"]) < when(os.environ["TARGET"])]
print(copies[-1]["backup_name"] if copies else "")' <<<"$kept")
  [[ -n "$label" ]] || fail 'no full copy is older than that minute'

  if [[ -z "${ARCHIVE_CLUSTER:-}" ]]; then
    # Store what has not been stored yet. The empty change marks that time went on after the minute.
    ask "SELECT pg_logical_emit_message(true, 'archive', '')" >/dev/null
    stored=$(ask 'SELECT pg_walfile_name(pg_switch_wal())')
    for _ in $(seq 60); do
      [[ $(ask "SELECT coalesce(last_archived_wal, '') >= '$stored' FROM pg_stat_archiver") == t ]] && break
      sleep 2
    done
    [[ $(ask "SELECT coalesce(last_archived_wal, '') >= '$stored' FROM pg_stat_archiver") == t ]] || say 'the newest changes are not stored yet: the last minutes may be out of reach'
  fi

  mkdir "$work" "$work/socket"
  trap 'pg_ctl -D "$work/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
  # One small file first: with a wrong key the full copy would be tried again for a quarter of an hour.
  timeout 120 wal-g wal-fetch "${label:5:24}" "$work/first" >"$work/fetch.log" 2>&1 || fail "could not read the storage. Is the encryption key the right one? $(tail -n 1 "$work/fetch.log")"
  rm "$work/first"
  say "fetching $label"
  wal-g backup-fetch "$work/data" "$label" >"$work/fetch.log" 2>&1 || fail "could not fetch it: $(tail -n 2 "$work/fetch.log")"
  # Settings of its own: no network, small, and it never writes to the storage.
  : >"$work/data/postgresql.auto.conf"
  touch "$work/data/recovery.signal"
  chmod 0700 "$work/data"
  echo 'local all all trust' >"$work/hba.conf"
  cat >"$work/postgresql.conf" <<CONF
data_directory = '$work/data'
hba_file = '$work/hba.conf'
listen_addresses = ''
unix_socket_directories = '$work/socket'
shared_buffers = 32MB
max_connections = 20
hot_standby = off
archive_mode = off
restore_command = 'bash $0 fetch "%f" "%p"'
recovery_target_timeline = 'latest'
$([[ -z "$target" ]] || echo "recovery_target_time = '$target'")
recovery_target_action = 'promote'
CONF
  export ARCHIVE_CLUSTER; ARCHIVE_CLUSTER=$(cluster)
  postgres -c config_file="$work/postgresql.conf" -D "$work/data" >"$work/server.log" 2>&1 &
  local server=$!
  until pg_isready -q -h "$work/socket" -U "$owner" -d postgres; do
    kill -0 "$server" 2>/dev/null || fail "could not reach that minute: $(grep -E 'FATAL|PANIC' "$work/server.log" | tail -n 2)"
    sleep 1
  done
  grep -oE 'recovery stopping (before|after).*|last completed transaction was at log time.*' "$work/server.log" >&2 || true

  # The second database is only complete or not there at all.
  ask "CREATE DATABASE \"$made\" TEMPLATE template0" >/dev/null
  if ! pg_dump -Fc --no-acl --no-owner -h "$work/socket" -U "$owner" "$name" | pg_restore -h /var/run/postgresql -U "$owner" -d "$made" -O --exit-on-error; then
    ask "DROP DATABASE \"$made\"" || true
    fail 'could not put it beside the live database'
  fi
  # Compared with the recovered server itself, then shown against the live database.
  local then_rows made_rows
  if ! then_rows=$(rows "$work/socket" "$name") || ! made_rows=$(rows /var/run/postgresql "$made") || [[ "$then_rows" != "$made_rows" ]]; then
    ask "DROP DATABASE \"$made\"" || true
    fail 'the second database is not complete'
  fi
  compare "$made"
  echo "Ready: $made. Nothing in use has changed."
}

ours() { [[ "$1" =~ ^${name}_(at|before)_([0-9]+|latest)$ ]] || fail "only databases made here: ${name}_at_… or ${name}_before_…"; }

compare() {
  ours "$1"
  local then_rows now_rows
  then_rows=$(rows /var/run/postgresql "$1")
  now_rows=$(rows /var/run/postgresql "$name")
  echo "Tables with another number of rows, then and now:"
  LC_ALL=C join -a 1 -a 2 -e none -o 0,1.2,2.2 <(echo "$then_rows") <(echo "$now_rows") | awk '$2 != $3'
}

use() {
  ours "$1"
  leading || fail 'this is not the main copy: run it on the other server'
  [[ -n $(ask "SELECT 1 FROM pg_database WHERE datname = '$1'") ]] || fail "$1 does not exist"
  local old; old="${name}_before_$(date -u +%Y%m%d%H%M%S)"
  # Undone within the same second, the name would still be taken.
  while [[ -n $(ask "SELECT 1 FROM pg_database WHERE datname = '$old'") ]]; do
    sleep 1
    old="${name}_before_$(date -u +%Y%m%d%H%M%S)"
  done
  [[ $(ask "SELECT count(*) FROM pg_stat_activity WHERE datname IN ('$name', '$1')") == 0 ]] || fail 'the application still uses the database: stop it on both servers first'
  # Both names change together, or neither.
  ask "BEGIN; ALTER DATABASE \"$name\" RENAME TO \"$old\"; ALTER DATABASE \"$1\" RENAME TO \"$name\"; COMMIT"
  echo "$1 is now $name. The one before it is kept as $old: to undo this, use $old."
}

drop() {
  ours "$1"
  ask "DROP DATABASE \"$1\""
  echo "Deleted $1."
}

command=${1:-}
case "$command" in
  check | keep | status) "$command" ;;
  push) push "${2:?}" ;;
  fetch) storage; exec wal-g wal-fetch "${2:?}" "${3:?}" ;;
  back | compare | use | drop) "$command" "${2:?see the top of this file}" ;;
  *) sed -n '2,/^#   archive drop/s/^# \{0,1\}//p' "$0"; exit 2 ;;
esac
