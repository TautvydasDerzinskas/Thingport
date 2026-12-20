<div align="center">
<img src="icon.png" alt="Thingport" width="96">
</div>

# Running Thingport on CasaOS

Thingport runs as a small Docker Compose stack: the Thingport container itself, its Postgres database and FlareSolverr,
which some model sites need. CasaOS's "customized apps" have a compose editor underneath, so the easiest paths are
either pasting the stack into that editor or running compose yourself over SSH.

> **Already running Thingport with separate `backend` and `frontend` containers?** That setup works until Thingport
> 2.0.0. [Move to one container](../../guides/one-container.md#casaos): same folder, same data.

## Option A: Install a customized app

1. **App Store** -> **Install a customized app** (the "+" / custom install button, wording
   varies slightly by CasaOS version) -> switch to the **Docker Compose** / YAML editor.
2. Paste in [`docker-compose.yml`](docker-compose.yml) from this folder.
3. Copy [`.env.example`](.env.example) into the environment variables section and fill in:
   - `AUTH_SECRET` -- any random string, e.g. `openssl rand -hex 32` from a terminal
   - `POSTGRES_PASSWORD` -- any password
4. Install/submit the form.

## Option B: Plain `docker compose` over SSH

1. SSH into CasaOS and create a folder for the stack, e.g. under `/DATA/AppData/thingport`.
2. Copy [`docker-compose.yml`](docker-compose.yml) and [`.env.example`](.env.example) into
   it, renaming the latter to `.env` and filling in the same values listed in Option A.
3. From inside that folder, run:
   ```bash
   docker compose up -d
   ```

Either way, Thingport creates two folders on first start:
`/DATA/AppData/thingport/postgres` (database) and `/DATA/AppData/thingport/storage` (your
imported models) -- CasaOS's conventional appdata location, so they show up in the Files
app alongside your other apps' data.

## Open it

Once the 3 containers show healthy/running, open `http://<your-casaos-ip>:8580` (the
`WEB_PORT` in `.env`; not 80, which the CasaOS dashboard uses). If you used Option A, CasaOS
should also pick up the exposed port and add a dashboard tile for it automatically; if not,
add one manually from the app's settings. The first account you register becomes the admin
account.

Then open **Administration → Overview → System Health** and click **Run full test**. Everything marked Required or
Recommended should be green; anything that isn't means part of Thingport won't work until it's fixed. See
[System Health](../../guides/system-health.md).

## Notes

- If Thingport can't write to `/DATA/AppData/thingport/storage`, check that folder's
  owning uid/gid and set `PUID`/`PGID` in your `.env` to match.
- Provider setup (the sign-in, key or token each site needs) works the same as any other install
  -- see [`docs/PROVIDER_SETUP.md`](../../PROVIDER_SETUP.md) in the main repo.
- To pin a specific build instead of `:latest`, add `THINGPORT_IMAGE` to your `.env`, e.g.
  `THINGPORT_IMAGE=ghcr.io/tautvydasderzinskas/thingport:1.10.0` (or `:1` for every 1.x).
