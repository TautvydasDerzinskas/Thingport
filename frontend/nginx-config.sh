#!/bin/sh
# Fills in nginx.conf's settings when the container starts: nginx's entrypoint runs /docker-entrypoint.d/*.sh, and the
# one-container image's entrypoint runs this with its own paths (docker/Dockerfile). A value that isn't valid is ignored,
# saying so, and the default used, the one-container image's (THINGPORT_SETUP=single) in brackets:
# - UPLOAD_MAX_MB (512): nginx's cap on one upload. The backend reads the same setting as its cap on one file, and
#   ignores what this ignores.
# - NGINX_PORT (80; 8080, as its nginx runs as the app user): the port nginx listens on.
# - BACKEND_ADDRESS (backend:8000; 127.0.0.1:8000, its own): where nginx finds the backend, host:port.
#
# Usage: nginx-config.sh [template] [target]
set -eu

me=$(basename "$0")
template=${1:-/etc/nginx/thingport/default.conf.template}
target=${2:-/etc/nginx/conf.d/default.conf}

if [ "${THINGPORT_SETUP:-}" = single ]; then
  default_port=8080
  default_backend=127.0.0.1:8000
else
  default_port=80
  default_backend=backend:8000
fi

trimmed() {
  printf '%s' "$1" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//'
}

ignored() {
  echo "$me: $1=$2 $3, so it's ignored"
}

# A whole number from 1 up, of at most $2 digits, without leading zeros (which the shell would read as octal and nginx's
# message would show); empty when it isn't one. The whole value, not line by line: anything but digits, a line break
# included, is refused.
whole_number() {
  digits=${1#"${1%%[!0]*}"}
  case $1 in
    "" | *[!0-9]*) ;;
    *) [ ${#1} -gt "$2" ] || printf '%s' "$digits" ;;
  esac
}

raw=$(trimmed "${UPLOAD_MAX_MB:-}")
limit=$(whole_number "$raw" 9)
if [ -z "$limit" ]; then
  [ -z "$raw" ] || ignored UPLOAD_MAX_MB "$raw" "isn't a whole number of megabytes"
  limit=512
fi

raw=$(trimmed "${NGINX_PORT:-}")
port=$(whole_number "$raw" 5)
if [ -z "$port" ] || [ "$port" -gt 65535 ]; then
  [ -z "$raw" ] || ignored NGINX_PORT "$raw" "isn't a port"
  port=$default_port
fi

# A host name or IPv4 address and a port: nothing nginx or the sed below would read as more than that.
raw=$(trimmed "${BACKEND_ADDRESS:-}")
backend=
case $raw in
  "" | *[!A-Za-z0-9._:-]* | :* | *:*:*) ;;
  *:*)
    backend_port=$(whole_number "${raw##*:}" 5)
    [ -z "$backend_port" ] || [ "$backend_port" -gt 65535 ] || backend=${raw%:*}:$backend_port
    ;;
esac
if [ -z "$backend" ]; then
  [ -z "$raw" ] || ignored BACKEND_ADDRESS "$raw" "isn't host:port"
  backend=$default_backend
fi

# Whole or not at all. A read-only file system, or a user who can't write there, keeps the config the image was built
# with.
rendered=$(sed -e "s/[\$]{UPLOAD_MAX_MB}/$limit/g" -e "s/[\$]{NGINX_PORT}/$port/g" \
  -e "s/[\$]{BACKEND_ADDRESS}/$backend/g" "$template")
if ! { printf '%s\n' "$rendered" > "$target.new"; } 2> /dev/null || ! mv -f "$target.new" "$target" 2> /dev/null; then
  rm -f "$target.new" 2> /dev/null || true
  echo "$me: can't write $target, so the settings the image was built with stay (uploads capped at 512 MB)"
  exit 0
fi
echo "$me: uploads capped at $limit MB (UPLOAD_MAX_MB), listening on $port, backend at $backend"
