# Move to one container

From Thingport 1.10.0, the backend and the web app run in one container, `thingport`, in place of the two containers
`backend` and `frontend`. It's one image with one version, and it's what NAS app stores can list. The two-container
setup keeps working, and gets every release, until **Thingport 2.0.0**, which drops it. Administration shows which
setup an instance runs, and links here while it's the older one.

Moving over takes a few minutes and keeps everything: your models and files, accounts, settings, and the address, so
Thingport Grab, Bridge, MCP clients and API tokens carry on as they were. The `db` and `flaresolverr` containers stay
as they are.

## What changes

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/one-container-merge-dark.svg">
  <img src="../assets/one-container-merge-light.svg" alt="The backend and frontend containers become one, thingport. All of the backend's settings stay on it. The frontend's one setting, UPLOAD_MAX_MB, is the same line the backend has, and its port moves over, ending in 8080. The db and flaresolverr containers, the volumes and .env stay as they are." width="100%">
</picture>

Only the compose file. Its two Thingport services become one: `backend` becomes `thingport`, `frontend` goes, and
everything the two had is on `thingport` now:

- **Every setting.** All of `backend`'s environment, as it was. `frontend` had one setting, `UPLOAD_MAX_MB`, the
  same line `backend` has, which now sets both the web server's limit and the backend's cap.
- **The port**, from `frontend`. It ends in `:8080` now, in place of `:80`; `WEB_PORT` on its left, and so your
  address, stays the same.
- **One image**, `thingport`, in place of `thingport-backend` and `thingport-frontend`.

`.env`, the volumes, `db` and `flaresolverr` stay as they are: `.env` fills in the same settings, for one container now.
The one line of `.env` that can change is a pinned version, in [step 3](#3-switch).

The whole file before, with two containers (comments left out):

```yaml title="docker-compose.yml, before" del={28-29,60-70}
services:
  db:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      - POSTGRES_USER=${POSTGRES_USER:-thingport}
      - POSTGRES_PASSWORD=${POSTGRES_PASSWORD:-thingport}
      - POSTGRES_DB=${POSTGRES_DB:-thingport}
    volumes:
      - thingport_db:/var/lib/postgresql/data
    networks:
      - app-net
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-thingport}"]
      interval: 5s
      timeout: 5s
      retries: 10

  flaresolverr:
    image: ghcr.io/flaresolverr/flaresolverr:latest
    restart: unless-stopped
    environment:
      - LOG_LEVEL=${FLARESOLVERR_LOG_LEVEL:-info}
      - TZ=${TZ:-UTC}
    networks:
      - app-net

  backend:
    image: ${BACKEND_IMAGE:-ghcr.io/tautvydasderzinskas/thingport-backend:latest}
    restart: unless-stopped
    environment:
      - PUID=${PUID:-1000}
      - PGID=${PGID:-1000}
      - AUTH_SECRET=${AUTH_SECRET:-changeme-secret}
      - AUTH_TOKEN_TTL=${AUTH_TOKEN_TTL:-43200}
      - SHUTDOWN_GRACE_MS=${SHUTDOWN_GRACE_MS:-8000}
      - UPLOAD_MAX_MB=${UPLOAD_MAX_MB:-512}
      - PUBLIC_URL=${PUBLIC_URL:-}
      - SMTP_HOST=${SMTP_HOST:-}
      - SMTP_PORT=${SMTP_PORT:-587}
      - SMTP_SECURE=${SMTP_SECURE:-false}
      - SMTP_USER=${SMTP_USER:-}
      - SMTP_PASS=${SMTP_PASS:-}
      - SMTP_FROM=${SMTP_FROM:-Thingport <no-reply@localhost>}
      - FILE_STORAGE=/app/storage
      - DATABASE_URL=postgresql://${POSTGRES_USER:-thingport}:${POSTGRES_PASSWORD:-thingport}@db:5432/${POSTGRES_DB:-thingport}?schema=public
      - CORS_ORIGINS=${CORS_ORIGINS:-}
      - FLARESOLVERR_URL=${FLARESOLVERR_URL:-http://flaresolverr:8191/v1}
      - FLARESOLVERR_REQUIRE_HTTPS=${FLARESOLVERR_REQUIRE_HTTPS:-false}
    depends_on:
      db:
        condition: service_healthy
      flaresolverr:
        condition: service_started
    volumes:
      - thingport_storage:/app/storage
    networks:
      - app-net

  frontend:
    image: ${FRONTEND_IMAGE:-ghcr.io/tautvydasderzinskas/thingport-frontend:latest}
    restart: unless-stopped
    environment:
      - UPLOAD_MAX_MB=${UPLOAD_MAX_MB:-512} # the same line backend has
    ports:
      - "${WEB_PORT:-80}:80"
    depends_on:
      - backend
    networks:
      - app-net

volumes:
  thingport_storage:
  thingport_db:

networks:
  app-net:
    driver: bridge
```

And after, with one:

```yaml title="docker-compose.yml, after" ins={28-29,31,56-57}
services:
  db:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      - POSTGRES_USER=${POSTGRES_USER:-thingport}
      - POSTGRES_PASSWORD=${POSTGRES_PASSWORD:-thingport}
      - POSTGRES_DB=${POSTGRES_DB:-thingport}
    volumes:
      - thingport_db:/var/lib/postgresql/data
    networks:
      - app-net
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-thingport}"]
      interval: 5s
      timeout: 5s
      retries: 10

  flaresolverr:
    image: ghcr.io/flaresolverr/flaresolverr:latest
    restart: unless-stopped
    environment:
      - LOG_LEVEL=${FLARESOLVERR_LOG_LEVEL:-info}
      - TZ=${TZ:-UTC}
    networks:
      - app-net

  thingport:
    image: ${THINGPORT_IMAGE:-ghcr.io/tautvydasderzinskas/thingport:latest}
    restart: unless-stopped
    stop_grace_period: 30s # new: time for saves under way to finish
    environment:
      - PUID=${PUID:-1000}
      - PGID=${PGID:-1000}
      - AUTH_SECRET=${AUTH_SECRET:-changeme-secret}
      - AUTH_TOKEN_TTL=${AUTH_TOKEN_TTL:-43200}
      - SHUTDOWN_GRACE_MS=${SHUTDOWN_GRACE_MS:-8000}
      - UPLOAD_MAX_MB=${UPLOAD_MAX_MB:-512} # was on both containers
      - PUBLIC_URL=${PUBLIC_URL:-}
      - SMTP_HOST=${SMTP_HOST:-}
      - SMTP_PORT=${SMTP_PORT:-587}
      - SMTP_SECURE=${SMTP_SECURE:-false}
      - SMTP_USER=${SMTP_USER:-}
      - SMTP_PASS=${SMTP_PASS:-}
      - SMTP_FROM=${SMTP_FROM:-Thingport <no-reply@localhost>}
      - FILE_STORAGE=/app/storage
      - DATABASE_URL=postgresql://${POSTGRES_USER:-thingport}:${POSTGRES_PASSWORD:-thingport}@db:5432/${POSTGRES_DB:-thingport}?schema=public
      - CORS_ORIGINS=${CORS_ORIGINS:-}
      - FLARESOLVERR_URL=${FLARESOLVERR_URL:-http://flaresolverr:8191/v1}
      - FLARESOLVERR_REQUIRE_HTTPS=${FLARESOLVERR_REQUIRE_HTTPS:-false}
    depends_on:
      db:
        condition: service_healthy
      flaresolverr:
        condition: service_started
    ports:
      - "${WEB_PORT:-80}:8080" # was on frontend, as :80
    volumes:
      - thingport_storage:/app/storage
    networks:
      - app-net

volumes:
  thingport_storage:
  thingport_db:

networks:
  app-net:
    driver: bridge
```

## Before you start

**Built from source**, with the repository's own `docker-compose.yml`? Leave that file as it is: it builds the two
containers and keeps your data in `./data`, and `git pull` with `docker compose up -d --build` updates it as before. The
steps below are for the pre-built images: their file keeps the data in Docker volumes, so in a source checkout it would
start with an empty library.

These are the ways to lose data. Each step below avoids them:

- **Run everything from the folder your `docker-compose.yml` is in now.** Docker names your volumes after that folder,
  so the same file in another folder starts with an empty library.
- **Keep `.env` as it is**, `POSTGRES_PASSWORD` and `AUTH_SECRET` above all. Only a pinned version changes, in
  [step 3](#3-switch).
- **Keep `DATABASE_URL` pointing at the `db` container.** Without it, Thingport starts a new, empty database of its own
  inside its container, and your library looks gone. It isn't: it's still in the `db` container. Put `DATABASE_URL`
  back and run `docker compose up -d`.
- **Never run `docker compose down -v`.** The `-v` deletes the volumes, and with them the database and your files.

## 1. Update the two-container setup

Bring the current setup to the latest release first, so the move changes one thing at a time:

```bash
docker compose pull
docker compose up -d
```

**Administration → Overview → Update Checker** then shows no newer version, and a "two containers" chip.

## 2. Back up

The move doesn't touch your volumes, but a backup costs little. Stop the backend first, so nothing changes between the
two copies, and leave the database running for its dump. From the same folder:

```bash
docker compose stop backend
touch thingport-db.dump && chmod 600 thingport-db.dump
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > thingport-db.dump
mkdir -m 700 thingport-storage-backup && docker compose cp backend:/app/storage/. thingport-storage-backup
```

The middle two lines save the database, the last a copy of your models' files. Both are made readable by you only
before anything goes in, as the dump holds password hashes and sign-ins. The copy is as big as your library: if
there's no room for it, the database dump is the part to keep. Leave the backend stopped: the switch below starts
Thingport again.

## 3. Switch

For an install made with `install.sh` or from the [Docker Compose guide](https://thingport.net/docs/install/), in the
folder with your `docker-compose.yml` and `.env`:

```bash
docker compose down
mv docker-compose.yml docker-compose.split.yml
curl -fsSL https://raw.githubusercontent.com/TautvydasDerzinskas/Thingport/main/docker-compose.deploy.yml -o docker-compose.yml
```

`docker compose down` stops and removes the old containers and keeps the volumes. Your old file stays next to the new
one as `docker-compose.split.yml`, for the [way back](#going-back). Have a `docker-compose.override.yml` too? Keep a
copy as `docker-compose.override.split.yml`, then move its `backend` lines to `thingport` and drop `frontend`, now:
Compose reads it with the new file in the next commands, and refuses one that still names `backend`.

Pinned a version in `.env` with `BACKEND_IMAGE` and `FRONTEND_IMAGE`? The new file reads neither, and would run
`:latest`. Replace the two with one `THINGPORT_IMAGE` at the same tag, such as
`THINGPORT_IMAGE=ghcr.io/tautvydasderzinskas/thingport:1.10.0`. Then:

```bash
docker compose pull
docker compose up -d
```

The first start takes a minute or two while Thingport checks the database. To follow it:
`docker compose logs -f thingport`.

### Your own compose file

Changed the compose file yourself? Stop Thingport and keep a copy first, then make the same change by hand:

```bash
docker compose down
cp docker-compose.yml docker-compose.split.yml
```

In `docker-compose.yml`, remove the `frontend` service, and turn `backend` into `thingport`, keeping its environment
and volumes, your own lines included (the whole file is in [What changes](#what-changes)):

```diff
-  backend:
-    image: ghcr.io/tautvydasderzinskas/thingport-backend:latest
+  thingport:
+    image: ghcr.io/tautvydasderzinskas/thingport:latest
     restart: unless-stopped
+    stop_grace_period: 30s
     environment:
       ...
       - DATABASE_URL=postgresql://...@db:5432/...
     depends_on:
       ...
+    ports:
+      - "${WEB_PORT:-80}:8080"
     volumes:
       - thingport_storage:/app/storage
       ...
-
-  frontend:
-    image: ghcr.io/tautvydasderzinskas/thingport-frontend:latest
-    ...
```

- The web app now listens on port 8080 inside the container, so the port line ends in `:8080`. The port on the left,
  your `WEB_PORT`, stays as it was.
- Had settings on `frontend`? `UPLOAD_MAX_MB` goes on `thingport`, once. Leave out `NGINX_PORT` and
  `BACKEND_ADDRESS`: the one container sets both itself.
- `stop_grace_period` gives saves under way time to finish when Thingport is stopped.
- A `container_name: backend` line can go. Nothing looks the container up by that name any more.
- Have a `docker-compose.override.yml` too? Keep a copy as `docker-compose.override.split.yml` and make the same change
  in it, before the commands below: Compose refuses an override that still names `backend`.
- Pinned images (`BACKEND_IMAGE`, `FRONTEND_IMAGE`, in the file or in `.env`) become one: `THINGPORT_IMAGE`, with the
  same version tag, such as `ghcr.io/tautvydasderzinskas/thingport:1.10.0`.

Then start it with your edited file:

```bash
docker compose pull
docker compose up -d
```

### Unraid

In the Docker tab's **Compose** section:

1. On the Thingport stack, click **Compose Down**.
2. Open the stack's compose file, replace it with the
   [Unraid compose file](https://raw.githubusercontent.com/TautvydasDerzinskas/Thingport/main/docs/install/unraid/docker-compose.yml)
   and save. Leave the stack's `.env` as it is.
3. Click **Compose Up**.

Your data is in `/mnt/user/appdata/thingport`, which the new file uses too. If `WEB_PORT` isn't in your `.env`, the new
file's default is 8580, not 80: add `WEB_PORT=80` to keep the old address.

### TrueNAS SCALE

- **Custom App:** **Apps** → Thingport → **Edit**, replace the YAML with the
  [TrueNAS compose file](https://raw.githubusercontent.com/TautvydasDerzinskas/Thingport/main/docs/install/truenas/docker-compose.yml),
  keep the environment variables as they are, and save.
- **Over SSH:** follow the [standard switch](#3-switch) in your dataset folder, with the TrueNAS file's address in the
  `curl` line.

Your data stays on the `APPDATA_PATH` dataset. If `WEB_PORT` isn't set, the new file's default is 8580, not 80: set
`WEB_PORT=80` to keep the old address.

### CasaOS

- **Customized app:** open the app's settings, replace its compose source with the
  [CasaOS compose file](https://raw.githubusercontent.com/TautvydasDerzinskas/Thingport/main/docs/install/casaos/docker-compose.yml),
  keep the environment variables, and save.
- **Over SSH:** follow the [standard switch](#3-switch) in your stack folder, with the CasaOS file's address in the
  `curl` line.

Your data stays in `/DATA/AppData/thingport`. If `WEB_PORT` isn't set, the new file's default is 8580, not 80: set
`WEB_PORT=80` to keep the old address.

### Portainer

1. **Stacks** → your Thingport stack → **Stop this stack**.
2. **Editor**: make the change from [your own compose file](#your-own-compose-file), keeping the environment variables.
3. **Update the stack**, with **Re-pull image** and **Prune services** on.
4. If the old `backend` and `frontend` containers are still listed under **Containers**, remove them. Their data is in
   the volumes, which stay.

Keep the stack's name: Portainer names its volumes after it.

### Behind a reverse proxy

A proxy that points at the host and `WEB_PORT` needs no change. One in the same Docker network that points at
`frontend:80` now points at `thingport:8080`. See [Behind a reverse proxy](reverse-proxy.md).

## 4. Check

1. Open Thingport at its usual address, sign in and open a model.
2. **Administration → Overview → Update Checker** shows a "one container" chip.
3. **Administration → Overview → System Health**: click **Run full test**. The **Database** row says "from
   DATABASE_URL". If it says "bundled in the container", `DATABASE_URL` is missing: see
   [Before you start](#before-you-start).

When all is well, the backup from step 2 can go.

## Going back

The two-container setup uses the same database and volumes, so you can go back to it, at the same version, until
2.0.0:

```bash
docker compose down
mv docker-compose.yml docker-compose.one.yml
mv docker-compose.split.yml docker-compose.yml
# Only if you kept a docker-compose.override.split.yml in step 3:
mv docker-compose.override.yml docker-compose.override.one.yml
mv docker-compose.override.split.yml docker-compose.override.yml
docker compose up -d
```

No old file? [docker-compose.split.yml](../../docker-compose.split.yml) is the two-container file.

## Why is the `db` container still there?

So the move never has to touch your database. The `thingport` image can also run Postgres inside itself, when no
`DATABASE_URL` is set: that's for NAS app stores, which install one container per app. The compose files keep `db`,
and that's the setup to stay on.
