#!/usr/bin/env bash
# Starts one production database (compose.production-database.yaml).
# primary: a new, empty volume becomes a new database that a standby may copy.
# standby: a new, empty volume becomes a live copy of the primary.
# A volume that already holds a database is started as it is, never overwritten.
set -euo pipefail
umask 077

fail() { echo "database-start: $1" >&2; exit 1; }
[[ "${DATABASE_ROLE:-}" == primary || "${DATABASE_ROLE:-}" == standby ]] || fail 'DATABASE_ROLE must be primary or standby'
[[ "${REPLICATION_PASSWORD:-}" =~ ^[0-9a-f]{32,}$ ]] || fail 'REPLICATION_PASSWORD must be hexadecimal, 32 characters or more'
source=/opt/accesslobby/tls run=/etc/accesslobby
for file in ca.crt server.crt server.key; do [[ -s "$source/$file" ]] || fail "missing TLS file $file"; done

# PostgreSQL refuses a key that others can read, and mounted files are readable.
install -d -o postgres -g postgres -m 0700 "$run"
install -o postgres -g postgres -m 0600 "$source"/{ca.crt,server.crt,server.key} "$run/"
cat > "$run/hba.conf" <<'RULES'
# Inside the container, for health checks and the owner's maintenance.
local   all         all         trust
# Everything else: encrypted, with a password. Replication only for its own role.
hostssl replication replicator  all  scram-sha-256
hostssl all         all         all  scram-sha-256
RULES
chown postgres:postgres "$run/hba.conf"

if [[ "$DATABASE_ROLE" == primary ]]; then
  # The image runs this once, only when it creates a new database.
  cat > /docker-entrypoint-initdb.d/10-replicator.sh <<'INIT'
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v password="$REPLICATION_PASSWORD" <<'SQL'
CREATE ROLE replicator WITH LOGIN REPLICATION PASSWORD :'password';
SQL
INIT
  chmod 0644 /docker-entrypoint-initdb.d/10-replicator.sh
elif [[ ! -s "$PGDATA/PG_VERSION" ]]; then
  [[ -n "${PRIMARY_HOST:-}" ]] || fail 'PRIMARY_PRIVATE_IP is required for a new standby'
  connection="host=$PRIMARY_HOST port=$PRIMARY_PORT user=replicator sslmode=verify-ca sslrootcert=$run/ca.crt"
  export PGPASSWORD="$REPLICATION_PASSWORD"
  # A copy that was interrupted leaves files but no usable database. Only that is
  # cleared: PG_VERSION is absent, or the marker below says the copy never finished.
  install -d -o postgres -g postgres -m 0700 "$PGDATA"
  find "$PGDATA" -mindepth 1 -delete
  gosu postgres psql "$connection dbname=postgres" -v ON_ERROR_STOP=1 -qAtc \
    "SELECT pg_create_physical_replication_slot('standby') WHERE NOT EXISTS (SELECT FROM pg_replication_slots WHERE slot_name='standby')" >/dev/null
  # Copied beside the final place and moved when whole, so a broken copy never starts.
  gosu postgres pg_basebackup -d "$connection" -D "$PGDATA/.copy" -X stream -S standby -R -c fast
  gosu postgres bash -c 'shopt -s dotglob; cd "$PGDATA/.copy"; for item in *; do [[ $item == PG_VERSION ]] || mv -- "$item" ..; done; mv PG_VERSION ..; cd ..; rmdir .copy'
  unset PGPASSWORD
fi

# max_slot_wal_keep_size: a standby that stays away cannot fill the primary's disk.
exec docker-entrypoint.sh postgres \
  -c ssl=on -c "ssl_cert_file=$run/server.crt" -c "ssl_key_file=$run/server.key" \
  -c "hba_file=$run/hba.conf" -c wal_level=replica -c hot_standby=on \
  -c max_wal_senders=5 -c max_replication_slots=5 -c max_slot_wal_keep_size=4GB \
  -c "cluster_name=accesslobby"
