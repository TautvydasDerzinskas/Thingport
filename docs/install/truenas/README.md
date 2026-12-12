<div align="center">
<img src="icon.png" alt="Thingport" width="96">
</div>

# Running Thingport on TrueNAS SCALE

Thingport runs as a small Docker Compose stack: the Thingport container itself, its Postgres database and FlareSolverr,
which some model sites need. There are two ways to run it on SCALE, depending on your version:

> **Already running Thingport with separate `backend` and `frontend` containers?** That setup works until Thingport
> 2.0.0. [Move to one container](../../guides/one-container.md#truenas-scale): same dataset, same data.

## Option A: Custom App via YAML (SCALE 24.10 "Electric Eel" and later)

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

## Option B: Plain `docker compose` over SSH (any SCALE version)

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

## Open it

Once the 3 containers show healthy/running, open `http://<your-truenas-ip>:8580` (the
`WEB_PORT` in `.env`; not 80, which TrueNAS's own web UI uses). The first account you
register becomes the admin account.

Then open **Administration → Overview → System Health** and click **Run full test**. Everything marked Required or
Recommended should be green; anything that isn't means part of Thingport won't work until it's fixed. See
[System Health](../../guides/system-health.md).

## Notes

- If Thingport can't write to `$APPDATA_PATH/storage`, check the dataset's owning
  uid/gid (`ls -n` on the parent folder) and set `PUID`/`PGID` in your `.env` to match.
- Provider setup (the sign-in, key or token each site needs) works the same as any other install
  -- see [`docs/PROVIDER_SETUP.md`](../../PROVIDER_SETUP.md) in the main repo.
- To pin a specific build instead of `:latest`, add `THINGPORT_IMAGE` to your `.env`, e.g.
  `THINGPORT_IMAGE=ghcr.io/tautvydasderzinskas/thingport:1.10.0` (or `:1` for every 1.x).
