#!/bin/bash
# Runs the one-container image's parts side by side, as the app user (docker/Dockerfile, after docker-entrypoint.sh): a
# Postgres of its own unless DATABASE_URL names a database, then the migrations, the backend, and nginx in front. When
# one part stops, the others are stopped and the container exits, for Docker to start it again. A stop lets nginx and
# the backend finish what's under way, the backend within SHUTDOWN_GRACE_MS, then ends Postgres.
set -uo pipefail

data=/app/data
pg_bin=/usr/libexec/postgresql18
pgdata=$data/postgres
password_file=$data/postgres.password
secret_file=$data/auth-secret
guide=https://thingport.net/docs/guides/one-container/

db_pid=
migrate_pid=
app_pid=
web_pid=

say() {
  echo "thingport: $*"
}

# Ends a part on the signal it shuts down cleanly on, and waits for it.
stop() {
  local pid=$1 signal=$2
  if [ -n "$pid" ] && kill -0 "$pid" 2> /dev/null; then
    kill -s "$signal" "$pid" 2> /dev/null
    wait "$pid" 2> /dev/null
  fi
}

# nginx's QUIT lets the requests it's passing on finish. It goes first, without waiting, so they get all of the
# backend's grace: its TERM lets requests and saves under way finish, within SHUTDOWN_GRACE_MS. Postgres's INT is its
# fast shutdown, which writes everything out without waiting for clients, as its one client, the backend, has gone.
# nginx is waited for last: a slow client can keep it sending what it has buffered, which needs no database, and
# Docker's stop timeout ends it.
stop_all() {
  trap '' TERM INT
  [ -z "$web_pid" ] || kill -s QUIT "$web_pid" 2> /dev/null
  stop "$app_pid" TERM
  stop "$migrate_pid" TERM
  stop "$db_pid" INT
  [ -z "$web_pid" ] || wait "$web_pid" 2> /dev/null
}

fail() {
  say "$*"
  stop_all
  exit 1
}

trap 'say "stopping"; stop_all; exit 0' TERM INT

# Letters and digits only, so it goes into a URL as it is. Cut here rather than by a head at the end of the pipe, whose
# early close would fail it under pipefail.
random() {
  local chars
  chars=$(head -c 96 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')
  printf '%s' "${chars:0:$1}"
}

secret() {
  (umask 077 && random "$1" > "$2")
}

start_database() {
  if [ ! -s "$pgdata/PG_VERSION" ]; then
    say "setting up its own database in $pgdata, as this is its first start"
    secret 32 "$password_file" || fail "couldn't write $password_file"
    "$pg_bin/initdb" --pgdata="$pgdata" --username=thingport --pwfile="$password_file" --auth=scram-sha-256 \
      --encoding=UTF8 --locale=C.UTF-8 > /dev/null || fail "couldn't set up the database in $pgdata"
  fi
  local version
  version=$(cat "$pgdata/PG_VERSION")
  [ "$version" = 18 ] || fail "the database in $pgdata is Postgres $version's, and this image runs 18: see $guide"
  # A container that was killed leaves its lock file, naming a process number of a container that's gone; Postgres
  # takes it for a server still running if that number is in use here, by anything. Kept only for a Postgres that is.
  if [ -f "$pgdata/postmaster.pid" ]; then
    local old
    old=$(head -n 1 "$pgdata/postmaster.pid")
    [ "$(cat "/proc/$old/comm" 2> /dev/null)" = postgres ] || rm -f "$pgdata/postmaster.pid"
  fi
  if [ ! -s "$password_file" ]; then
    say "$password_file is missing, so the database gets a new password"
    local fresh
    fresh=$(random 32)
    echo "ALTER ROLE thingport PASSWORD '$fresh'" \
      | "$pg_bin/postgres" --single -D "$pgdata" postgres > /dev/null || fail "couldn't set the database's password"
    # Kept only once the database took it, so a reset that failed is tried again at the next start.
    (umask 077 && printf '%s' "$fresh" > "$password_file") || fail "couldn't write $password_file"
  fi
  say "using its own database in $pgdata (DATABASE_URL names another)"

  # Only this container reaches it: no socket file, and TCP on its own loopback, which pg_dump and pg_restore use too.
  "$pg_bin/postgres" -D "$pgdata" -c listen_addresses=127.0.0.1 -c port=5432 -c unix_socket_directories= &
  db_pid=$!
  local waited=0
  # Long enough to replay what a container that was killed hadn't written out.
  until pg_isready -q -h 127.0.0.1 -p 5432; do
    kill -0 "$db_pid" 2> /dev/null || fail "the database stopped while starting"
    waited=$((waited + 1))
    [ "$waited" -lt 600 ] || fail "the database didn't start within 10 minutes"
    sleep 1
  done

  local password
  password=$(cat "$password_file")
  if [ "$(PGPASSWORD=$password psql -w -h 127.0.0.1 -U thingport -d postgres -tAc \
    "SELECT 1 FROM pg_database WHERE datname = 'thingport'")" != 1 ]; then
    PGPASSWORD=$password createdb -w -h 127.0.0.1 -U thingport thingport || fail "couldn't make the thingport database"
  fi
  export DATABASE_URL="postgresql://thingport:$password@127.0.0.1:5432/thingport?schema=public"
  # For System health to say which database this is.
  export THINGPORT_DATABASE=bundled
}

# A database of its own, such as the db container of a setup moved over from two containers, may still be starting.
wait_for_database() {
  # libpq takes the address but not Prisma's parameters, such as schema=.
  local address=${DATABASE_URL%%\?*} waited=0
  while [ "$waited" -lt 120 ]; do
    pg_isready -q -d "$address"
    # 0 answering, 3 an address pg_isready can't read: either way the migrations say more.
    case $? in 0 | 3) return ;; esac
    waited=$((waited + 1))
    sleep 1
  done
  say "the database in DATABASE_URL isn't answering yet, so the migrations try anyway"
}

cd /app || fail "no /app"

if [ -z "${DATABASE_URL:-}" ]; then
  start_database
else
  say "using the database in DATABASE_URL"
  wait_for_database
fi

# Without one, sign-ins would be signed with a default that everyone knows.
if [ -z "${AUTH_SECRET:-}" ]; then
  if [ ! -s "$secret_file" ]; then
    secret 64 "$secret_file" || fail "couldn't write $secret_file"
    say "made a secret to sign sign-ins with, kept in $secret_file (AUTH_SECRET replaces it)"
  fi
  AUTH_SECRET=$(cat "$secret_file")
  export AUTH_SECRET
fi

# In the background, so a stop during a long migration is taken at once rather than after it.
./node_modules/.bin/prisma migrate deploy &
migrate_pid=$!
wait "$migrate_pid" || fail "applying the database migrations failed"
migrate_pid=

node dist/server.js &
app_pid=$!
mkdir -p /tmp/nginx || fail "couldn't make /tmp/nginx"
nginx -c /etc/nginx/thingport/nginx.conf -e stderr -g 'daemon off;' &
web_pid=$!

parts=("$app_pid" "$web_pid")
[ -z "$db_pid" ] || parts+=("$db_pid")
wait -n "${parts[@]}"
status=$?
gone=()
kill -0 "$web_pid" 2> /dev/null || gone+=(nginx)
kill -0 "$app_pid" 2> /dev/null || gone+=("the backend")
[ -z "$db_pid" ] || kill -0 "$db_pid" 2> /dev/null || gone+=("the database")
say "${gone[*]:-a part} stopped (exit status $status), so the others are stopped too"
stop_all
# Never 0, so a restart policy of on-failure starts it again too.
[ "$status" -ne 0 ] || status=1
exit "$status"
