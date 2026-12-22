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

## Google Drive

Thingport can copy every backup to your Google Drive, so a broken or stolen server doesn't take the backups along. It
sees only the files it makes there, nothing else in your Drive.

Google wants to know which app is asking, so you make a small Google project of your own once. It's free, needs no
review, and takes about five minutes. Open **Administration → Backups**, then **Set up** or **Settings** under
**Automatic backups**, click **Add a place** and pick **Google Drive**. Thingport takes you through it:

1. **Create your Google project.** Open Google's quick setup, sign in with the account whose Drive you want to use, choose
   **Desktop app**, accept the terms and click **Continue**. Then click **Download JSON**.
2. **Give Thingport the file.** Drop it on the page, or paste the client ID and secret.
3. **Turn on Google Drive.** Click **Enable** on the page Thingport opens. Signing in works without it, but connecting
   fails.
4. **Sign in.** Open Google and allow access. The last page doesn't load, as its address starts with
   `http://localhost`: that's expected. Copy the whole address and paste it into Thingport. Turn on
   [encryption](#encryption) if you want it, and click **Test and connect**.

Keep the JSON file somewhere safe. **A new server finds your backups only when it's connected with the same Google
project and account**, as Google shows an app only its own files.

The backups are in a folder called **Thingport backups**, unless you give it another name. You may rename or move the
folder in Drive: on a new server, enter its new name under **Folder**, or it won't be found. Don't change or delete what's in it: delete backups in Thingport instead. They count towards your
Drive's room, 15 GB on a free account.

**When Google signs Thingport out**, the page says so: click **Sign in again** and do step 4 once more. It happens when you
remove Thingport's access in your Google account, or when it hasn't been used for six months. In a project whose
consent screen is set to **Testing** it happens every seven days: the quick setup above avoids that.

A Thingport instance uses the folder alone. For a second one, give its folder another name. How copying works, and what
happens when it fails, is the same as [for a bucket](#an-s3-bucket).

## An S3 bucket

Thingport can copy every backup to an S3 bucket too, so a broken or stolen server doesn't take the backups along. That's
Amazon S3, Cloudflare R2, Backblaze B2, or a server of your own that speaks S3, such as MinIO or Garage.

First, at the service:

1. Make a **private** bucket. Leave versioning and object lock off: with them on, backups Thingport deletes still take
   room, or can't be deleted.
2. Make an access key for that bucket only. It has to be able to list, read, write and delete.

| Service       | Where the key is made                   | What it needs                                                                                                                                                    |
| ------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Amazon S3     | IAM → a user → **Security credentials** | `s3:ListBucket`, `s3:ListBucketMultipartUploads` on the bucket, and `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`, `s3:AbortMultipartUpload` on what's in it |
| Cloudflare R2 | **R2** → **Manage API tokens**          | **Object Read & Write** on the bucket                                                                                                                            |
| Backblaze B2  | **Application Keys**                    | **Read and Write** on the bucket                                                                                                                                 |
| Your own      | The server's own settings               | Read, write and delete on the bucket                                                                                                                             |

Then in Thingport:

1. Open **Administration → Backups**, then **Set up** or **Settings** under **Automatic backups**.
2. Under **Save to**, click **Add a place** and pick the service.
3. Fill in the bucket and the keys. Amazon also needs the **region**, such as `eu-central-1`. The others need the
   **address** the service shows, without the bucket's name. One on your own network may start with `http://`.
4. Turn on **Encrypt with a password** if you want it (see below), and click **Test and connect**. Thingport writes,
   reads and deletes a small file to see that the keys can do all of that.

The backups you have are copied first, then each new one once it's made, also the ones you make yourself. Only new and
changed files are sent. A copy that's cut off, by a lost connection or a restart, goes on from the files already sent; one cut
off part-way is sent again. When copying fails, every admin gets a notification, the page says why, and Thingport tries again every half hour.

Each place keeps as many automatic backups as you set under **Backups to keep**, or all of them while automatic backups
are off. Deleting a backup deletes it there too.
Turn a place off to stop copying to it, or **Disconnect** it from its ⋮ menu: the backups in it stay either way.

The bucket's folder belongs to one Thingport instance at a time. When you connect one that another instance still uses,
Thingport asks first, and the other instance then stops copying there. Give each instance a folder of its own.

### Encryption

This is for Google Drive too.

It's off unless you turn it on, and it can only be chosen when a place is added. With it, files, their names and the
database are encrypted before they leave the server, and only someone with the password can open them.

**On another server, nobody can restore these backups without the password, not even you.** This server keeps the key
while the place is connected, so it doesn't ask. Keep the password in a password manager, not only on this server. The
backups on the server itself aren't encrypted.

## Keep no copy on the server

Is the server's disk too small for a second copy of the library? Once a place is connected, turn **This server** off under
**Save to**. From then on:

- A new backup goes straight to the places that are on. Only files that change while it's made, and the database, need
  room on the server for a moment.
- The backups already on the server are deleted once every place that's on has them.
- **Restore** and **Download** fetch the backup from its place.
- A backup works when at least one place gets all of it. When none does, it fails: every admin gets a
  notification, or for one made by hand, whoever started it.
  The next one goes on from what was sent.

The first backup sends the whole library, which can take hours. Other backups and restores wait until it's done. With no
place left on, backups stay on the server again.

## What's in a backup

| In it                                                                       | Left out                                                       |
| --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Every file in the storage folder: models, supporting files, pictures, icons | 3MFs adapted for a slicer, which are made again when needed    |
| The whole database: accounts, collections, chats, history and settings      | Uploads and imports still under way                            |
|                                                                             | `.env` and your compose file, so keep a copy of those yourself |

A backup holds password hashes, people's provider sign-ins and the keys of the places backups are copied to. It isn't
encrypted, except in [a place you gave a password](#encryption). Keep the file, the folder, the Drive and the bucket where only you
can read them.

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

Copied your backups to [Google Drive](#google-drive) or [an S3 bucket](#an-s3-bucket)? Connect it on the new server the
same way, with its password if it has one. Its backups join the list, and **Restore** fetches what it needs from there.
Restore before you turn on automatic backups: from then, older automatic ones past **Backups to keep** are deleted from
the place too. A restore also brings back the backup's own schedule and **Backups to keep**, so if you want to keep more
of them than that, turn the place off under **Save to** first: you can still restore from it. A restore keeps the places
connected at that moment, not the ones from the backup.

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
