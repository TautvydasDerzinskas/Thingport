# Backups

**Administration → Backups** saves your library so you can get it back: every model with its files and pictures, and
the accounts, collections and settings that go with them. Make a backup when you like, or let Thingport make one every
day or week. Automatic backups are off until you turn them on.

People can keep working while a backup is made. Only for its last moments, usually seconds, do saves wait.

## Make a backup file

1. Open **Administration → Backups** and click **Create file** under **One backup file**.
2. The page shows how far it is. You can leave: a notification says when it's done.
3. Click **Download** beside the new backup, and keep the file somewhere other than this server.

The file is a plain `.tar`, about as big as your library. Models and pictures are compressed already, so it isn't
compressed again. The backup itself also stays on the server until you delete it from its ⋮ menu.

## Turn on automatic backups

Click **Set up** under **Automatic backups**, then pick:

- **Schedule**: daily, or weekly with its day.
- **Time**: by the clock of the computer you set it on. A backup missed because the server was off is made once it's
  back.
- **Backups to keep**: 3, 7, 14 or 30. Older automatic ones are deleted. Ones you made yourself stay.

If an automatic backup fails, every admin gets a notification, and the page says why.

The first backup copies everything. Each one after it copies only what's new or changed, so a week of daily backups
takes little more room than one. Each is still complete on its own: you can download or delete any of them without
touching the others.

## Another disk

Backups go to a hidden `.backups` folder inside the storage folder unless you give them a place of their own. There
they help when a model is deleted or a file is damaged, but not when the disk fails. The page warns when backups and
library share a disk.

To keep them on another disk or a network share, mount it at `/app/backups` and start the container again:

```yaml title="docker-compose.yml" ins={4}
thingport:
  volumes:
    - thingport_storage:/app/storage
    - /mnt/backup-disk/thingport:/app/backups
```

With the two-container setup, the line goes on `backend`. The folder must be writable by the user Thingport runs as
(`PUID` and `PGID`, 1000 by default). Backups made before stay in the storage folder's `.backups`: move what's in it
to the new folder to keep them.

Running Thingport without Docker? Set `BACKUP_DIR` to the folder. One inside the storage folder isn't used.

You can also copy the backups folder elsewhere with a tool you already use, such as a NAS's own backup. Copy the whole
folder, as backups share files in it.

## What's in a backup

| In it                                                                       | Left out                                                       |
| --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Every file in the storage folder: models, supporting files, pictures, icons | 3MFs adapted for a slicer, which are made again when needed    |
| The whole database: accounts, collections, chats, history and settings      | Uploads and imports still under way                            |
|                                                                             | `.env` and your compose file, so keep a copy of those yourself |

A backup holds password hashes and people's provider sign-ins, and it isn't encrypted. Keep the file and the folder
where only you can read them.

A file that can't be read is left out, and the backup says how many were.

## Restore a backup

Restoring takes everything back to the backup's moment: models, files, accounts and settings. What was added or changed
since is gone, so Thingport offers to back up the current library first. Only files in a place the backup couldn't read
are left as they are.

1. Open **Administration → Backups** and click **Restore** beside a backup.
2. Leave **Back up the current library first** on unless you're sure, and click **Restore**.
3. The page shows each step. People can keep working while files are copied. For the last step Thingport is out of
   reach for a moment, then it restarts and everyone signs in again.

If anything goes wrong before the database is replaced, nothing is changed and the page says why. If the server stops
before then, the restore is dropped and your library is as it was: start it again. If it stops after, Thingport
finishes the restore at its next start. It doesn't open until every file is back: if it keeps restarting, its
log names a file it can't put back, usually for a folder it may not write to or a full disk.

A backup from an older release is brought up to this one. One whose database has changes this release doesn't know is refused: update Thingport first.
Models that were waiting to be published to a site when the backup was made aren't sent again.

The restore needs room beside the library for the files that differ. Without Docker, or in a container with no
`restart` policy, start Thingport again yourself once it stops.

### From a downloaded file, or on a new server

Click **Choose file** under **Restore from a file** and pick the `.tar`. It joins the list once every file in it is
checked, and nothing changes until you click **Restore**. Keep the page open while it uploads.

On a new server, install Thingport, make the first account, and do the same. That account is replaced by the ones in
the backup, so sign in with yours from then.

Have the backups folder itself? Mount it at `/app/backups` instead, and its backups are in the list.

## Restore by hand

When the page isn't an option, a backup file is still a plain archive. You need a Thingport instance on the release
that made it or a newer one: `manifest.json` in the file names the release. Unpack it first:

```bash
tar -xf thingport-backup-20261222-030000-ab12.tar
cd thingport-backup-20261222-030000-ab12
```

It holds `database.dump`, a `pg_dump` of the database, and `storage`, the storage folder.

### Onto a new instance, with Migrate

This works with every setup. Install Thingport, make the first account, and give **Administration → Migrate** the
`database.dump` and the `storage` folder, as in [Move to another Thingport instance](migrate.md#4-run-the-migration).
People, models and collections come over. Chats, API tokens and the audit log don't.

### Everything as it was, with a `db` container

These commands **replace the instance's database**. Run them from the folder with your `docker-compose.yml`, with
`BACKUP` set to the unpacked folder. On the two-container setup, write `backend` in place of `thingport`.

First check the backup. Go on only if this prints both `The dump is whole` and a list of tables:

```bash
BACKUP=./thingport-backup-20261222-030000-ab12

# The dump's checksum is in manifest.json. On a Mac without sha256sum, write shasum -a 256.
grep -q "\"$(sha256sum < "$BACKUP/database.dump" | cut -c1-64)\"" "$BACKUP/manifest.json" && echo "The dump is whole"
docker compose run --rm --no-deps -T --entrypoint pg_restore thingport --list < "$BACKUP/database.dump" | grep "TABLE DATA"
```

Then put it back, in the same terminal:

```bash
docker compose stop thingport

# The database: emptied, then filled from the backup. pg_restore is Thingport's own, as the db container's may be older.
docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "DROP SCHEMA public CASCADE" -c "CREATE SCHEMA public"'
docker compose run --rm --no-deps -T --entrypoint sh thingport -c 'pg_restore --exit-on-error --no-owner --no-privileges -d "${DATABASE_URL%%\?*}"' < "$BACKUP/database.dump"

# The files, then their owner: use your PUID:PGID.
docker compose cp "$BACKUP/storage/." thingport:/app/storage/
docker compose run --rm --no-deps --entrypoint chown thingport -R 1000:1000 /app/storage

docker compose start thingport
```

Files already in the storage folder stay unless the backup has one at the same path. Thingport brings an older
backup's database up to its own release when it starts.
