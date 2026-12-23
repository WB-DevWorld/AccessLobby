#!/bin/sh
# Run on the server that holds the live copy, only after the main databases'
# server is lost or switched off. Makes both copies the main databases.
# Refuses while a main database still answers: two main databases would each
# take part of the changes. Then set DATABASE_PRIVATE_IP to this server's
# private address on both application servers and deploy them
# (docs/runbooks/three-server-production.md).
set -eu

container() {
  found=$(docker ps --filter "label=com.docker.compose.service=$1" --filter "volume=/var/lib/postgresql/data" --format '{{.ID}}')
  [ "$(printf '%s\n' "$found" | grep -c .)" = 1 ] || { echo "Expected one running $1 container here" >&2; exit 1; }
  echo "$found"
}
ask() { docker exec -u postgres "$1" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qAtc "$1"' ask "$2"; }

iam=$(container iam-db) identity=$(container identity-db)
# Check both before changing either.
for id in "$iam" "$identity"; do
  if [ "$(ask "$id" 'SELECT pg_is_in_recovery()')" = t ] &&
     docker exec "$id" sh -c 'pg_isready -q -t 5 -h "$PRIMARY_HOST" -p "$PRIMARY_PORT"'; then
    echo "The main database still answers. Stop it first: nothing was changed." >&2; exit 1
  fi
done
for id in "$iam" "$identity"; do
  if [ "$(ask "$id" 'SELECT pg_is_in_recovery()')" = t ]; then
    [ "$(ask "$id" 'SELECT pg_promote(true, 60)')" = t ] || { echo "Promotion did not finish: see the database log" >&2; exit 1; }
  fi
done
echo "Both copies are now the main databases. Next: DATABASE_PRIVATE_IP on both application servers."
