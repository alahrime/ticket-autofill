#!/usr/bin/env bash
# A throwaway Postgres cluster for the api tests, under ${TMPDIR:-/tmp}/myopic-pg on port 54329, trust auth on
# 127.0.0.1 only. Run it again to start the cluster if it's stopped. Prints the TEST_DATABASE_URL export:
#   eval "$(tools/pg-local.sh)"
# Postgres won't run as root: when run as root, initdb and pg_ctl run as the 'postgres' system user.
set -euo pipefail

DIR="${TMPDIR:-/tmp}/myopic-pg"
PORT=54329

bindir="$(pg_config --bindir 2>/dev/null || true)"
if [ -z "$bindir" ] || [ ! -x "$bindir/initdb" ]; then
  bindir="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -n 1)"
fi
if [ -z "$bindir" ] || [ ! -x "$bindir/initdb" ]; then
  echo "pg-local.sh: no initdb found (install Postgres 16, or put its bin on PATH)" >&2
  exit 1
fi

as_pg() {
  if [ "$(id -u)" -eq 0 ]; then
    runuser -u postgres -- "$@"
  else
    "$@"
  fi
}

if [ ! -s "$DIR/PG_VERSION" ]; then
  mkdir -p "$DIR"
  if [ "$(id -u)" -eq 0 ]; then chown postgres:postgres "$DIR"; fi
  chmod 700 "$DIR"
  as_pg "$bindir/initdb" -D "$DIR" -U postgres --auth=trust --encoding=UTF8 --locale=C >&2
fi

if ! as_pg "$bindir/pg_ctl" -D "$DIR" status >/dev/null 2>&1; then
  as_pg "$bindir/pg_ctl" -D "$DIR" -l "$DIR/server.log" -w \
    -o "-p $PORT -c listen_addresses=127.0.0.1 -k $DIR" start >&2
fi

echo "export TEST_DATABASE_URL=postgres://postgres@127.0.0.1:$PORT/postgres"
