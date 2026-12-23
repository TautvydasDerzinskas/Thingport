<div align="center">
<img src="icon.png" alt="Thingport" width="96">
</div>

# Running Thingport on Unraid

Thingport is in Unraid's **Community Applications**, so it installs from the **Apps** tab like any other app. That's the
way we recommend: one container, with its own database, and no passwords or secrets to make up. The
[Compose stack](#other-way-a-compose-stack) further down still works, for running your own Postgres or keeping
FlareSolverr in the same stack.

> **Already running Thingport as a Compose stack?** Stay on it: it keeps getting updates, and the app starts with an
> empty library. See [Already on a Compose stack?](#already-on-a-compose-stack) If yours still has separate `backend`
> and `frontend` containers, [move to one container](../../guides/one-container.md#unraid) before Thingport 2.0.0.

## Install from Community Applications

1. Open the **Apps** tab, search for **Thingport** and click **Install**. If the tab asks you to install Community
   Applications first, do that.
2. The defaults suit most servers. Check these, then click **Apply**:

   | Setting     | Default                                   | What it's for                                                                          |
   | ----------- | ----------------------------------------- | -------------------------------------------------------------------------------------- |
   | Web port    | `8580`                                    | The port you open Thingport on. Change it if something else uses it.                   |
   | Data        | `/mnt/user/appdata/thingport-app/data`    | Thingport's database and sign-in secret.                                               |
   | Storage     | `/mnt/user/appdata/thingport-app/storage` | Your models and their pictures. It grows with your library, so pick a share with room. |
   | PUID / PGID | `99` / `100`                              | Unraid's `nobody` and `users`. Leave them unless your shares belong to someone else.   |

   The public address and the mail server are optional, among the advanced settings. You can also set both later in
   Administration.

3. In the **Docker** tab, click the Thingport icon and choose **WebUI**, or open `http://<your-unraid-ip>:8580`, with
   your own web port if you changed it. The first start sets up the database, so give it a minute. The first account you
   register becomes the admin account.
4. Set up [FlareSolverr](#flaresolverr), then [check it](#check-it).

### FlareSolverr

FlareSolverr gets imports past the bot checks some model sites show. MakerWorld, Printables, Thingiverse, MyMiniFactory,
Thangs and CGTrader need it: without it, imports from them fail whenever a check appears. The app doesn't include it:

1. Install **FlareSolverr** from the **Apps** tab.
2. In Thingport, open **Administration** → **Connections** → **FlareSolverr** and enter `http://<your-unraid-ip>:8191/v1`.
   Use the server's IP address: container names don't resolve on Unraid's default bridge network.

System Health warns that this address is plain HTTP. The requests never leave the server, so you can leave it.

### Updates

The app follows the tag `1`, the newest 1.x version. The **Docker** tab shows when an update is ready, and you choose
when to apply it. Thingport 2 will need a change of tag, so it never arrives by surprise.

To stay on one version, edit the container and set **Repository** to an exact one, e.g.
`ghcr.io/thingport/thingport:1.10.1`.

### Back up

Back up the **Data** and **Storage** folders together, with the container stopped: a copy of a running database may not
open again. Both are in `/mnt/user/appdata/thingport-app` unless you picked another share for one of them.

### More folders

For the [consume folder](../../guides/consume-folder.md), edit the container, add a **Path** and set its container path to
`/app/consume` and its host path to a folder of yours.

### Already on a Compose stack?

There's no need to move. The app keeps its library in a folder of its own, `/mnt/user/appdata/thingport-app`, so
installing it doesn't touch your stack's. Don't point it at `/mnt/user/appdata/thingport`: two databases would then share
one set of files.

If you do want to move, [Migrate](../../guides/migrate.md#online-with-a-token) copies people and models from one running
Thingport to another. Install the app on another web port, then follow that guide with your stack as the old instance. It
needs room for a second copy of your library, and we haven't tested it on Unraid yet, so keep the stack until you've
checked that everything came over.

If you bring **Instance settings** too, they replace the app's FlareSolverr address with the stack's, which doesn't work
here. Enter [the one with your server's IP address](#flaresolverr) again afterwards.

## Other way: a Compose stack

This runs Thingport as a small Docker Compose stack: the Thingport container, its Postgres database and FlareSolverr.
Unraid has no Compose support of its own, so it needs a plugin.

### 1. Install the Compose Manager plugin

Apps tab -> search **Compose Manager** -> install **Compose Manager** (or **Compose Manager
Plus**). It adds a **Compose** section to the Docker tab.

### 2. Create the stack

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

### 3. Open it

Once the 3 containers show healthy/running, open `http://<your-unraid-ip>:8580` (the
`WEB_PORT` in `.env`; not 80, which Unraid's own web UI uses). The thingport container also
gets a WebUI button and the Thingport icon in the Docker tab, via the `net.unraid.docker.*`
labels already set in the compose file. The first account you register becomes the admin
account.

## Check it

Open **Administration → Overview → System Health** and click **Run full test**. Everything marked Required or
Recommended should be green, apart from the [FlareSolverr plain-HTTP warning](#flaresolverr) on the app; anything else
that isn't means part of Thingport won't work until it's fixed. See
[System Health](../../guides/system-health.md).

## Notes

- If Thingport can't write to its storage folder, check that folder's owning uid/gid and set `PUID`/`PGID` to match, in
  the app's settings or your stack's `.env`.
- The app's template is in [Thingport/unraid-templates](https://github.com/Thingport/unraid-templates).
- Provider setup (the sign-in, key or token each site needs) works the same as any other install
  -- see [`docs/PROVIDER_SETUP.md`](../../PROVIDER_SETUP.md) in the main repo.
- To pin the Compose stack to a build instead of `:latest`, add `THINGPORT_IMAGE` to its `.env`, e.g.
  `THINGPORT_IMAGE=ghcr.io/thingport/thingport:1.10.1` (or `:1` for every 1.x).
