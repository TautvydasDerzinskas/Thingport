#!/usr/bin/env bash
# Starts the one-container image and checks that it works, as app-image.yml does before it tags a build:
# 1. On its own: the app and the API answer through nginx, an upload over UPLOAD_MAX_MB gets the app's own message,
#    and the first person can register.
# 2. Stopped and started again as another PUID/PGID (Unraid's 99:100), and NGINX_PORT and BACKEND_ADDRESS empty: the
#    stop is clean, within Docker's 10 s, and the same person signs in, so the database kept their account.
# 3. With a database of its own in DATABASE_URL, the way a setup moved over from two containers keeps its db
#    container: no database is set up inside. nginx runs on another NGINX_PORT here.
# Each start also runs the image's own health check, which has to follow the port nginx was given.
#
# Usage: scripts/test-single-image.sh [image]     (thingport:local by default)
# Uses port 18080 (TEST_PORT), and removes the containers, volumes and network it makes.
set -euo pipefail

image=${1:-thingport:local}
port=${TEST_PORT:-18080}
name=thingport-single-test
base=http://127.0.0.1:$port
account='{"displayName":"Single test","email":"single-test@example.com","password":"single-test-password"}'
volumes=(-v "$name-data:/app/data" -v "$name-storage:/app/storage")

cleanup() {
  docker rm -f "$name" "$name-db" > /dev/null 2>&1 || true
  docker volume rm "$name-data" "$name-storage" "$name-db" > /dev/null 2>&1 || true
  docker network rm "$name" > /dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup

fail() {
  echo "FAIL: $*" >&2
  docker logs --tail 150 "$name" >&2 || true
  exit 1
}

ok() {
  echo "ok: $*"
}

# Runs the image with these docker run options and waits for its health check's address to answer. nginx listens on
# $inner_port in the container.
inner_port=8080
start() {
  docker run -d --name "$name" -p "127.0.0.1:$port:$inner_port" -e UPLOAD_MAX_MB=1 "$@" "$image" > /dev/null
  local up=
  for _ in $(seq 150); do
    [ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || fail "the container stopped while starting"
    if curl -fsS "$base/api/health" 2> /dev/null | grep -q '"ok":true'; then up=1 && break; fi
    sleep 2
  done
  [ -n "$up" ] || fail "/api/health didn't answer within 5 minutes"
  # Run now rather than waited for.
  docker exec "$name" sh -c "$(docker inspect -f '{{index .Config.Healthcheck.Test 1}}' "$name")" \
    || fail "the image's health check fails with nginx on port $inner_port"
}

post() {
  curl -sS -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d "$2" "$base$1"
}

echo "1. On its own"
start "${volumes[@]}"
curl -fsS "$base/" | grep -q 'id="root"' || fail "the app's page isn't served"
ok "the app and the API answer through nginx"
said=$(head -c 2000000 /dev/zero | curl -sS -w ' %{http_code}' --data-binary @- "$base/api/upload-limit-check")
case $said in
  *upload_too_large*' 413') ok "an upload over UPLOAD_MAX_MB gets the app's message" ;;
  *) fail "an upload over UPLOAD_MAX_MB got: ${said:0:200}" ;;
esac
token=$(curl -fsS -H 'Content-Type: application/json' -d "$account" "$base/api/register" \
  | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
[ -n "$token" ] || fail "registering didn't give a token"
curl -fsS -H "Authorization: Bearer $token" "$base/api/settings/version-check" | grep -q '"setup":"single"' \
  || fail "the update check doesn't say one container"
ok "the first person registered, and the update check says one container"

echo "2. Stopped, and started again as 99:100"
docker stop "$name" > /dev/null
[ "$(docker inspect -f '{{.State.ExitCode}}' "$name")" = 0 ] || fail "the stop wasn't clean within 10 s"
docker logs "$name" 2>&1 | grep -q 'database system is shut down' || fail "the database didn't shut down cleanly"
ok "the stop was clean"
docker rm "$name" > /dev/null
start "${volumes[@]}" -e PUID=99 -e PGID=100 -e NGINX_PORT= -e BACKEND_ADDRESS=
[ "$(post /api/login "$account")" = 200 ] || fail "the same person can't sign in after the restart"
ok "the same person signs in"
docker rm -f "$name" > /dev/null

echo "3. With a database in DATABASE_URL"
docker network create "$name" > /dev/null
docker run -d --name "$name-db" --network "$name" -v "$name-db:/var/lib/postgresql/data" \
  -e POSTGRES_USER=thingport -e POSTGRES_PASSWORD=thingport -e POSTGRES_DB=thingport postgres:16-alpine > /dev/null
# Not waited for here: the image waits for it.
inner_port=8081
start --network "$name" -e AUTH_SECRET=single-test-secret -e NGINX_PORT=$inner_port \
  -e DATABASE_URL="postgresql://thingport:thingport@$name-db:5432/thingport?schema=public"
[ "$(post /api/register "$account")" = 200 ] || fail "registering failed with the database in DATABASE_URL"
docker exec "$name" test ! -e /app/data/postgres || fail "a database was set up inside anyway"
ok "it uses that database, and sets up none inside, and the health check follows NGINX_PORT"

echo "All checks passed for $image."
