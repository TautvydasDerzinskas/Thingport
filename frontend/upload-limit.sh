#!/bin/sh
# Writes UPLOAD_MAX_MB into nginx.conf when the container starts (nginx's entrypoint runs /docker-entrypoint.d/*.sh):
# nginx's cap on one upload. The backend reads the same setting as its cap on one file. A value that isn't a whole
# number of megabytes from 1 up is ignored, as the backend ignores it.
set -eu

me=$(basename "$0")
template=/etc/nginx/thingport/default.conf.template
target=/etc/nginx/conf.d/default.conf

raw=$(printf '%s' "${UPLOAD_MAX_MB:-}" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
# Without leading zeros, which the shell would read as octal and nginx's message would show.
digits=${raw#"${raw%%[!0]*}"}
limit=512
# The whole value, not line by line: anything but digits, a line break included, is refused. Nine digits at most, as
# the backend takes.
case $raw in
  "") ;;
  *[!0-9]*) echo "$me: UPLOAD_MAX_MB=$raw isn't a whole number of megabytes, so it's ignored" ;;
  *)
    if [ ${#raw} -le 9 ] && [ -n "$digits" ]; then
      limit=$digits
    else
      echo "$me: UPLOAD_MAX_MB=$raw isn't a whole number of megabytes, so it's ignored"
    fi
    ;;
esac

# Whole or not at all. A read-only file system, or a user who can't write there, keeps the config the image was built
# with (512 MB).
rendered=$(sed "s/[\$]{UPLOAD_MAX_MB}/$limit/g" "$template")
if ! { printf '%s\n' "$rendered" > "$target.new"; } 2> /dev/null || ! mv -f "$target.new" "$target" 2> /dev/null; then
  rm -f "$target.new" 2> /dev/null || true
  echo "$me: can't write $target, so uploads stay capped at 512 MB"
  exit 0
fi
echo "$me: uploads capped at $limit MB (UPLOAD_MAX_MB)"
