<div align="center">
<img src="icon.png" alt="Thingport" width="96">
</div>

# Running Thingport on Unraid

Thingport runs as a small Docker Compose stack: the Thingport container itself, its Postgres database and FlareSolverr,
which some model sites need. Thingport isn't in the Community Applications store, so install it as a Compose stack.
Unraid has no Compose support of its own, so this needs a plugin.

> **Already running Thingport with separate `backend` and `frontend` containers?** That setup works until Thingport
> 2.0.0. [Move to one container](../../guides/one-container.md#unraid): same appdata, same data.

## 1. Install the Compose Manager plugin

Apps tab -> search **Compose Manager** -> install **Compose Manager** (or **Compose Manager
Plus**). It adds a **Compose** section to the Docker tab.

## 2. Create the stack

1. Docker tab -> **Compose** -> **Add New Stack**, name it `thingport`.
2. Open the stack's compose file and paste in [`docker-compose.yml`](docker-compose.yml)
   from this folder (or point the plugin's "Import from URL" at the raw GitHub URL for
   that file, if it supports it).
3. Copy [`.env.example`](.env.example) into the stack's environment variables (Compose
   Manager exposes an `.env` editor per stack) and fill in:
   - `AUTH_SECRET` -- any random string, e.g. `openssl rand -hex 32` from a terminal
   - `POSTGRES_PASSWORD` -- any password
4. **Compose Up**.

Thingport creates two appdata folders on first start:
`/mnt/user/appdata/thingport/postgres` (database) and
`/mnt/user/appdata/thingport/storage` (your imported models). Back these up like any other
appdata share.

## 3. Open it

Once the 3 containers show healthy/running, open `http://<your-unraid-ip>:8580` (the
`WEB_PORT` in `.env`; not 80, which Unraid's own web UI uses). The thingport container also
gets a WebUI button and the Thingport icon in the Docker tab, via the `net.unraid.docker.*`
labels already set in the compose file. The first account you register becomes the admin
account.

Then open **Administration → Overview → System Health** and click **Run full test**. Everything marked Required or
Recommended should be green; anything that isn't means part of Thingport won't work until it's fixed. See
[System Health](../../guides/system-health.md).

## Notes

- If Thingport can't write to `/mnt/user/appdata/thingport/storage`, check that folder's
  owning uid/gid and set `PUID`/`PGID` in your `.env` to match.
- Provider setup (the sign-in, key or token each site needs) works the same as any other install
  -- see [`docs/PROVIDER_SETUP.md`](../../PROVIDER_SETUP.md) in the main repo.
- To pin a specific build instead of `:latest`, add `THINGPORT_IMAGE` to the stack's `.env`, e.g.
  `THINGPORT_IMAGE=ghcr.io/tautvydasderzinskas/thingport:1.10.0` (or `:1` for every 1.x).
