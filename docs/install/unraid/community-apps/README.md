# Thingport's Unraid template

The Unraid Community Applications (CA) template for [Thingport](https://github.com/Thingport/Thingport), a self-hosted
library for 3D print models. It installs one container, which runs its own database.

These files are written and tested in
[`docs/install/unraid/community-apps`](https://github.com/Thingport/Thingport/tree/main/docs/install/unraid/community-apps)
of the Thingport repository, and copied unchanged to
[`Thingport/unraid-templates`](https://github.com/Thingport/unraid-templates), which CA reads. Change them there first.

The template's address, which must stay the same:
`https://raw.githubusercontent.com/Thingport/unraid-templates/main/templates/thingport.xml`

## Versions

CA offers two choices when you install:

| Tag                | Updates                                                                  |
| ------------------ | ------------------------------------------------------------------------ |
| `1.10.1` (default) | None by itself: you change the tag in the container's settings to update |
| `1`                | Unraid offers each new 1.x version                                       |

Thingport 2 will need a change of tag with either choice.

## Already running Thingport with Compose?

Stay on your Compose stack. This template starts with a new, empty database, so it wouldn't show your existing library,
even though it uses the same `storage` folder. The
[Unraid Compose guide](https://github.com/Thingport/Thingport/blob/main/docs/install/unraid/README.md) still applies.

## FlareSolverr

Optional: it gets imports past Cloudflare checks on some model sites. Install FlareSolverr from CA, then enter
`http://<server-ip>:8191/v1` in Thingport under **Administration → Connections → FlareSolverr**. Use the server's IP
address: container names don't resolve on Unraid's default bridge network.

## For maintainers

### After a Thingport release

1. In the Thingport repository, set the new version in `<Repository>` in `templates/thingport.xml` and in the table
   above. For a new major version, change the `<Branch>` tag and its description too.
2. Run `node --test .github/scripts/unraid-template.test.mjs`.
3. Once merged, copy the folder's contents to `Thingport/unraid-templates`.

### Test on an Unraid server

Use a server without a Thingport install, or change both appdata paths first.

1. Copy `templates/thingport.xml` to `/boot/config/plugins/dockerMan/templates-user/my-Thingport.xml`.
2. **Docker → Add Container**, choose **Thingport** under Template, and apply.
3. Check the icon and the WebUI button, and register an account.
4. Restart the container and sign in again.
5. Change the tag to `1`, apply, and check that the account is still there.

The choice between the two tags only appears when installing through CA.

## Licence

The files in this repository are under the [MIT licence](LICENSE). Thingport itself has
[its own licence](https://github.com/Thingport/Thingport/blob/main/LICENSE), the AGPL-3.0.
