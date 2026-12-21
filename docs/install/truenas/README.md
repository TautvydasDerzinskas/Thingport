<div align="center">
<img src="icon.png" alt="Thingport" width="96">
</div>

# Running Thingport on TrueNAS SCALE

Thingport is an app in the TrueNAS **community** catalog, so on SCALE 24.10 "Electric Eel" and later it installs from
**Apps** like any other app. That's the way we recommend. The [Custom App and `docker compose`](#other-ways-custom-app-or-docker-compose)
setups further down still work, for older SCALE versions or to keep FlareSolverr in the same stack.

> **Already running Thingport with separate `backend` and `frontend` containers?** That setup works until Thingport
> 2.0.0. [Move to one container](../../guides/one-container.md#truenas-scale): same dataset, same data.

## Install from the TrueNAS catalog

> **FlareSolverr isn't included.** The Custom App and `docker compose` setups bring it along, but the catalog app is
> Thingport and its database only. MakerWorld, Printables, Thingiverse, MyMiniFactory, Thangs and CGTrader need it:
> install FlareSolverr as its own app too ([step 5](#flaresolverr)), or imports from them fail whenever they show a bot
> check.

1. **Apps** → **Discover Apps**, search for **Thingport** and click **Install**.
   Not listed? Turn on the **community** train in the Apps settings (**Configuration** → **Settings**), then click
   **Refresh Catalog**.
2. Fill in the form:

   | Field                            | What to set                                                                                                                                                                  |
   | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Timezone                         | Yours.                                                                                                                                                                       |
   | Postgres Image                   | Postgres 18, the only choice.                                                                                                                                                |
   | Database Password                | Any password. Thingport uses it; you won't need it again. Don't change it later: the database keeps the first one, and Thingport could no longer reach it.                   |
   | Additional Environment Variables | Optional, e.g. `PUBLIC_URL`, `UPLOAD_MAX_MB` or the `SMTP_*` settings, as described in [`.env.example`](.env.example).                                                       |
   | User ID / Group ID               | 568 / 568 (TrueNAS's `apps` user) unless your folders belong to someone else. The container starts as root and runs Thingport as this user and group.                        |
   | WebUI Port                       | 30687, or any free port.                                                                                                                                                     |
   | Data Storage                     | `/app/data`: the sign-in secret Thingport makes on first start.                                                                                                              |
   | Library Storage                  | `/app/storage`: your models and their files. A Host Path is safest: deleting the app can delete its ixVolumes, but never a dataset you chose, and you can share it over SMB. |
   | Thingport Postgres Data Storage  | The database. For a Host Path, tick **Automatic Permissions** (or give the folder to uid/gid 999), or Postgres can't start.                                                  |
   | Additional Storage               | Optional, e.g. a folder mounted at `/app/consume` for the [consume folder](../../guides/consume-folder.md).                                                                  |

   Each storage entry can be an ixVolume (TrueNAS makes the dataset) or a Host Path (a folder you choose).

3. Click **Install**. There's no `AUTH_SECRET` to set: Thingport makes its own on first start.
4. Once the app shows **Running**, open `http://<your-truenas-ip>:30687` (or the port you chose). The first account you
   register becomes the admin account.
5. Set up [FlareSolverr](#flaresolverr).

### FlareSolverr

FlareSolverr gets imports past the Cloudflare challenges and bot checks model sites show from time to time. These sites
need it:

- MakerWorld
- Printables
- Thingiverse
- MyMiniFactory
- Thangs
- CGTrader

Without it, imports from them work until a check appears, then fail until it clears. See the FlareSolverr column in
[Providers](../../PROVIDER_SETUP.md).

The catalog app doesn't bundle it, so install the **FlareSolverr** app from the same catalog. Then in Thingport open
**Administration** → **Connections** → **FlareSolverr** and enter `http://<your-truenas-ip>:30098` (FlareSolverr's
default WebUI port there). System Health warns that this address is plain HTTP. The requests never leave the NAS, so
you can leave it.

The FlareSolverr app needs SCALE 24.10.2.2 or later, though Thingport itself installs on any 24.10. On an earlier
24.10, update TrueNAS first, or use the [Custom App](#option-a-custom-app-via-yaml-scale-2410-electric-eel-and-later)
instead, which brings FlareSolverr along.

### Already on a Custom App install?

The catalog app keeps its data in other places and runs a newer Postgres than the Custom App's compose file. Moving
over is a backup and restore, not a switch, and there are no tested steps for it yet. Your Custom App keeps getting
updates: there's no need to move.

## Other ways: Custom App or `docker compose`

These run Thingport as a small Docker Compose stack: the Thingport container, its Postgres database and FlareSolverr.

### Option A: Custom App via YAML (SCALE 24.10 "Electric Eel" and later)

1. **Apps** -> **Discover Apps** -> **Custom App** -> **Install via YAML**.
2. Paste in [`docker-compose.yml`](docker-compose.yml) from this folder.
3. Copy [`.env.example`](.env.example) into the app's environment variables editor and
   fill in:
   - `APPDATA_PATH` -- a dataset on one of your pools, e.g. `/mnt/tank/apps/thingport`
     (replace `tank` with your actual pool name)
   - `AUTH_SECRET` -- any random string, e.g. `openssl rand -hex 32` from a terminal
   - `POSTGRES_PASSWORD` -- any password
4. **Save/Install**.

If your SCALE version's Custom App form doesn't offer YAML upload, use Option B instead.

### Option B: Plain `docker compose` over SSH (any SCALE version)

1. Create a dataset for the stack, e.g. `/mnt/tank/apps/thingport`, from **Datasets** in
   the UI (or `mkdir -p` it over SSH).
2. SSH into TrueNAS and copy [`docker-compose.yml`](docker-compose.yml) and
   [`.env.example`](.env.example) into that dataset, renaming the latter to `.env` and
   filling in the same values listed in Option A above.
3. From inside the dataset folder, run:
   ```bash
   docker compose up -d
   ```

Either way, Thingport creates two folders on first start:
`$APPDATA_PATH/postgres` (database) and `$APPDATA_PATH/storage` (your imported models).
Since these live on a dataset, they're covered by whatever snapshot/replication tasks you
already have configured for that pool.

### Open it

Once the 3 containers show healthy/running, open `http://<your-truenas-ip>:8580` (the
`WEB_PORT` in `.env`; not 80, which TrueNAS's own web UI uses). The first account you
register becomes the admin account.

## Check it

Open **Administration → Overview → System Health** and click **Run full test**. Everything marked Required or
Recommended should be green, apart from the [FlareSolverr plain-HTTP warning](#flaresolverr) on the catalog app;
anything else that isn't means part of Thingport won't work until it's fixed. See
[System Health](../../guides/system-health.md).

## Notes

- If Thingport can't write to its storage, check the folder's owning uid/gid (`ls -n` on the parent folder) and set
  **User ID** / **Group ID** in the catalog app, or `PUID`/`PGID` in your `.env`, to match.
- Provider setup (the sign-in, key or token each site needs) works the same as any other install
  -- see [`docs/PROVIDER_SETUP.md`](../../PROVIDER_SETUP.md) in the main repo.
- The catalog app moves to a new Thingport version when TrueNAS updates its catalog entry, and **Apps** offers the
  update. With the Custom App or `docker compose`, pin a build instead of `:latest` by adding `THINGPORT_IMAGE` to your
  `.env`, e.g. `THINGPORT_IMAGE=ghcr.io/thingport/thingport:1.10.1` (or `:1` for every 1.x).
