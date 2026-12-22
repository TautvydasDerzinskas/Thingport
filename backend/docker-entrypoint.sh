#!/bin/sh
set -e

PUID=${PUID:-1000}
PGID=${PGID:-1000}
APP_USER=appuser
APP_GROUP=appgroup

# Align group with requested PGID (create or update in-place).
if getent group "$PGID" > /dev/null 2>&1; then
  APP_GROUP="$(getent group "$PGID" | cut -d: -f1)"
elif getent group "$APP_GROUP" > /dev/null 2>&1; then
  addgroup -g "$PGID" "$APP_GROUP" 2> /dev/null || true
fi

# Align user with requested PUID.
if id "$APP_USER" > /dev/null 2>&1; then
  deluser "$APP_USER" > /dev/null 2>&1 || true
  adduser -D -u "$PUID" -G "$APP_GROUP" -s /sbin/nologin "$APP_USER"
fi

# Make sure mounted data directories are writable by the runtime user.
CHOWN_MODE=${CHOWN_MODE:-minimal}
mkdir -p /app/storage /app/data
if [ "$CHOWN_MODE" = "recursive" ]; then
  chown -R "$PUID":"$PGID" /app/storage /app/data 2> /dev/null || true
else
  chown "$PUID":"$PGID" /app/storage /app/data 2> /dev/null || true
fi

# The optional consume folder is only there when mounted; consumed files are moved out of it.
if [ -d /app/consume ]; then
  chown "$PUID":"$PGID" /app/consume 2> /dev/null || true
fi

# Likewise the optional folder backups are kept in.
if [ -d /app/backups ]; then
  if [ "$CHOWN_MODE" = "recursive" ]; then
    chown -R "$PUID":"$PGID" /app/backups 2> /dev/null || true
  else
    chown "$PUID":"$PGID" /app/backups 2> /dev/null || true
  fi
fi

if [ "${THINGPORT_SETUP:-}" = single ]; then
  # The one-container image (docker/Dockerfile): thingport-run.sh starts its database as the runtime user and applies
  # the migrations once it's up. Postgres only starts on a folder its user owns, and the secrets beside it are readable
  # by their owner alone: a changed PUID leaves all of them to the last. Only changed when it isn't theirs, as root may
  # not change owners at all on some mounts (NFS with root squashed).
  if [ -d /app/data/postgres ] && [ "$(stat -c %u /app/data/postgres)" != "$PUID" ]; then
    chown -R "$PUID":"$PGID" /app/data/postgres
  fi
  for secret in /app/data/postgres.password /app/data/auth-secret; do
    if [ -e "$secret" ] && [ "$(stat -c %u "$secret")" != "$PUID" ]; then chown "$PUID":"$PGID" "$secret"; fi
  done
  # nginx opens its access log by name, /dev/stdout: Docker's pipe (or terminal), which is root's until handed over.
  if [ "$(readlink /proc/self/fd/1)" != /dev/null ]; then
    chown "$PUID" /proc/self/fd/1 2> /dev/null || true
  fi
  thingport-nginx-config.sh /etc/nginx/thingport/default.conf.template /etc/nginx/thingport/site.conf
else
  # Managed migrations: apply any pending Prisma migrations before the app starts.
  npx prisma migrate deploy
fi

exec su-exec "$APP_USER" "$@"
