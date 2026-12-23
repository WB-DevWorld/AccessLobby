#!/usr/bin/env bash
# Patroni runs this once, in the first copy of a new database.
set -euo pipefail
# Its owner is the user Patroni connects as.
psql "$1" -v ON_ERROR_STOP=1 -v name="$DATABASE_NAME" <<'SQL'
CREATE DATABASE :"name";
SQL
