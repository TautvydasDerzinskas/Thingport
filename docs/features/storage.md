# Plain files on your disk

Thingport stores models as ordinary files in its storage folder, not locked inside a database. Back them up with any
tool you already use, and browse them like any other folder.

## Choose the folder layout

Under **Administration → Storage**, admins build the folder structure from blocks:

- Category or folder, with parent ones as parent folders
- Collection
- Tags
- Creator
- Model name and model ID
- File name, optionally with the plate number first
- A folder with a fixed name of your own, such as `Library`

Every user's files sit in a folder of their own first, so a file ends up at, for example,
`<user>/Props/Workshop/Cable clip/Cable clip.3mf`. The layout can also be typed as text, such as
`{category-or-folder}/{model}/{filename}`.

Everything else that belongs to a model sits beside its files: supporting files and prepared prints next to the model
files, and what Thingport makes from it (gallery and description images, thumbnails, renders, 3D previews and copies
adapted for a slicer) in an `Images` folder next to them, so the folder's size is everything the model takes:

```
<user>/Props/Workshop/Cable clip/
  Cable clip.3mf
  Assembly.pdf
  Images/
    <image>.jpg
    Description/
    Thumbnails/
    Renders/
    3D previews/
    Slicer copies/
```

A model whose files came in folders, from its site or its zip, keeps them as folders beside its other files:
`<user>/Organizers/Cable organizer/USB C version/Lid.stl`. A folder named `Images` there becomes `Images (files)`, so it
stays apart from the pictures.

With a layout that keeps several models in one folder, such as `{category-or-folder}/{model} - {filename}`, the
pictures folder takes the model's name too: `Cable clip - Images`, and so does each folder of its files. Installations from before this layout have their
pictures and supporting files moved in beside the model files in the background the first time they start; 3D previews
follow the same way the first time an installation from before they moved in starts, and slicer copies are made again
when next needed.

A model with a [licence](licenses.md#licensetxt) also has a `LICENSE.txt` beside its files, unless an admin turned that
off under **Administration → Storage → Licence files**.

Change the layout later and existing files are moved to match in the background, with progress shown as they go.
Renaming a model renames its files too, so the folders stay readable. **Browse files** shows where each model's files
are now: a folder tree beside the list, each folder's size split by kind and its share of the one it's in, sorted by
name or size. Search all of storage by name, or pick kinds (model files, supporting files, pictures and so on) or
**Missing** to list matching files across every folder, the biggest first. Each file's **⋮** menu, or a right-click,
downloads it, opens your own model, or shows a search result in its folder; a supporting file says where it came from,
and can be deleted, restored from its site when it's missing, or have its entry removed. The owner is told when one of
theirs goes. Free up space's supporting files dry run has **Show these files** to list what it would delete.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../frontend/src/assets/screenshots/dark/65_admin_storage_browser.png">
  <img src="../../frontend/src/assets/screenshots/light/65_admin_storage_browser.png" alt="Browse files: the storage folder tree with each folder's size, and the biggest folders listed beside it, each split by kind" width="100%">
</picture>

## Disk space

The top of **Administration → Storage** shows how much of the disk Thingport's storage takes, split by kind: model
files, supporting files, 3D previews, old 3D previews, photos, thumbnails and renders, description images, prepared
prints, slicer copies, and everything else (Studio designs, tag pictures, icons and profile pictures). It's measured every few minutes at most.

### Free up space

**Free up space** offers what can go, each with about how much it frees:

- **Old 3D previews**: a new 3D preview or render is drawn beside the old one each time their format changes, and
  previews of models deleted before previews were removed with them stayed behind. Nothing shows them.
- **Compress 3D previews**: packs each 3D preview to about a fifth of its size with mesh compression (meshopt), rounding
  shapes to a few thousandths of a millimetre, finer than the viewer shows. New previews are packed as they're drawn,
  so this is only needed once, for the ones drawn before. A preview too big to pack in the memory a render may use stays as it is.
- **Slicer copies**: the copies of 3MFs adapted for a slicer or printer. They're made again the next time a model is
  opened in one, which takes a few seconds.
- **Extra photos**: deletes each model's photos after the first 1, 3, 5 or 10, the cover always kept. This can't be
  undone, so it's never ticked for you and asks first. It also sets **Photos kept per model** to the same number.
- **Supporting files**: deletes the files kept beside models (guides, CAD sources, pictures, archives and the like) of
  the kinds and formats you pick; none is picked at first, and a picked kind's formats are all on until you untick
  one. With **Only kept from imports** on, the default, files people added stay. Before it runs it shows how many files
  and how much space would go, from how many models, and whose they are; if they change before you start (an import
  keeps another), it shows them again rather than deleting any you didn't see. Plates and prepared prints are never touched,
  and a model with no plates keeps its last script or CAD file. This can't be undone, so it's never ticked for you and
  asks first; each owner other than the admin who ran it is told how many of their files went.

The first three are ticked when there's anything to free. The clean-ups run in the background one after another, each
with its progress, and closing the dialog doesn't stop them; a notification says how much was freed. They can't run
while files are being moved or identical files are being checked, and neither of those can start while they run.

### Photos kept per model

**Photos kept per model** says how many photos an import or a re-sync keeps from a model's page, the cover first: all of
them (the default), 10, 5, 3 or 1. A photo that couldn't be downloaded doesn't count, so the next one is taken. Models
already stored keep theirs until **Free up space** trims them, and photos users upload aren't limited. A pick saves at
once: the row dims with a spinner until it's saved, then shows a tick, and one that couldn't be saved goes back to what
is.

### Site files kept per model

**Site files kept per model** says how much of a site's other files an import keeps for each model, beside its model
files: instructions, documents, drawings and pictures not in its gallery. Off keeps none, 25, 100 (the default) or
500 MB, or Any, up to the instance's import size limit. A model keeps 100 of them at most, and an import stops asking
the site for more once it has downloaded two and a half times the limit for one model, counting files it read and then
left out. What doesn't fit is left out and the model imports without it. Models already stored keep theirs, and files
users add aren't limited. The sites that bring them are listed under [importing](importing.md#what-comes-with-a-model).

## The same model for several users

When several users import the same model, each gets a copy of its files in their own folder. Admins can have
Thingport save the space of those copies with the **Clone identical files (copy-on-write)** switch under
**Administration → Storage → Identical files**. It's off by default, and every file is then stored on its own. Turned
on, a file that's already stored is cloned copy-on-write on btrfs, XFS and ZFS 2.2 or later: the copy takes no extra
space until one of them changes, and each user's file stays their own. On other filesystems the file is stored as
usual.

This covers a model's own files, its supporting files and prepared print files, its gallery images and the images in
its description, and a file is matched against all of those: the same bytes may be one user's model file and another's
supporting file. Plate thumbnails, 3D preview files, profile pictures and files a model keeps in a folder outside its
own (models from before the storage layout was added, or plates left where they were found) aren't shared. Gallery
images are compared as Thingport stores them, after resizing and re-encoding, not as downloaded.

The disk space under **Administration → Overview** counts a copy-on-write clone in full, as the filesystem doesn't
say which parts are shared.

Thingport recognises a file by its content, so this applies to uploads, consume-folder imports and imports from any
site alike. It still downloads the file first; only the space on disk is saved. Turning it off leaves existing clones
as the ordinary, independent files they are.

### Files stored before

Turning the switch on also goes over the files already stored, in the background, with its progress under **Existing
files** in the same card. It first records a hash for every stored file, then replaces files with the same content by
clones of the oldest one; each keeps its own name, place and owner, only the bytes on disk are shared. **Check
again** (the refresh button) goes over them once more, for files stored while the switch was off or ones that couldn't
be checked before: files a run already made share are recognised and left alone, so checking again costs little. The
saving it reports is an upper bound, on a re-run too: a file that was moved or had its permissions changed since is
cloned again and counted again, though it may already have shared its space. Where the filesystem can't clone, only the hashes are recorded. Turning the switch
off stops a run. If a run hits an error it ends early and the card says so; the server log has the details and **Check
again** carries on. It waits for a move of files to finish, and a move can't be started while it runs.

Each replacement is made beside the original, read back and compared byte for byte, and only put in place after
checking again that the original is still the same file and still where its model keeps it; otherwise it's left as it
is. Until the replacement is in place and the original is known to be unchanged, the original keeps a second name
beside it, which takes no space: if something wrote to it in that instant, it's renamed back over the replacement (a
rename needs no free space), and if Thingport stops in the middle, the next start settles it from what's on disk,
keeping the original's bytes whenever it can't tell. Only files in Thingport's storage folder are touched, and never
a file with another hard link, on another filesystem, in a folder that links out of storage, or that a model left where
it was found. The legacy shared folders (`bundles/`, from before the storage layout was added) are neither cloned,
replaced nor offered as copies to share.

Things to know:

- Don't edit or move files in the storage folder from outside Thingport while it runs. A program that holds a file
  open and writes to it in the instant it's replaced can lose that write, as the operating system offers no way to
  swap two files in one step from here.
- Deleting a model at the very moment its file is replaced can, rarely, leave a clone behind that no model owns. It takes
  space only. Browse files doesn't list it: model and supporting files are listed from their records, and only the
  pictures folders are read from disk, so a clone left in one of those folders shows there. (A run notices most
  deletes of that kind and removes the clone again.)
- The lock that keeps a move of files and a replacement apart works inside one Thingport process, which is how it
  runs; two instances on the same storage aren't supported.
- Extended attributes and access control lists aren't copied to a replacement (permissions and owner are, and times
  to the microsecond, as Node sets nothing finer).
- Snapshots of the storage keep the old copies, so the space freed is an upper bound. A file is recognised as already
  shared by its inode and change time; moving it to another folder or changing its permissions changes the latter, and
  the next check then replaces it by a clone once more, which saves nothing but is counted.
- Rarely, if a crash and a write to the same file both happen in the instant of a replacement, and the file and its
  original both differ from what was checked, both are kept and the log names them; the original sits beside the file
  as a hidden `.reuse.tmp` file until you've looked at it.
- A newer Thingport that re-encodes gallery images differently only means fewer of them match.

Each copy-on-write copy is an independent file, so editing one on disk never changes another user's. Before a stored
file is reused, the copy is read back and checked against the new import, and a stored file that changed since it was
recorded isn't reused.

Copying or backing up the storage folder with a tool that doesn't keep reflinks, such as plain `rsync` or `cp`, writes
every copy out in full at the destination. Reflink-aware tools, such as `cp --reflink` or `btrfs send`, keep the
saving.

## When the files are gone

Thingport keeps the files in the storage folder and only the models' details in the database. The two have to travel
together: moving an instance without its storage volume, restoring a database backup against an empty folder, or
deleting the folder by accident leaves a library listing models with nothing behind them -- no pictures, nothing to
open, print or download.

Thingport notices. When a look at your library finds that a fair share of your models have lost every one of their
files, it offers a repair:

- **Fetch the missing files.** The files of each model are downloaded again from the site it came from. The models
  themselves stay as they are: names, tags, collections, favourites, view counts and collection order are untouched,
  and so is any file of theirs still on disk, such as instructions or a prepared print you added. A model whose site
  can't be reached is left exactly as it was rather than lost. Models from MakerOnline and
  OwlCAD wait until [Thingport Grab](../../extension/README.md) next visits that site -- MakerOnline's files and
  OwlCAD's CAD projects come only through it -- and the files it brings then replace theirs.
- **Delete these models.** The models with no files are removed for good, with their details, tags and collection
  entries. Models whose files are there aren't touched.

Uploads, and models from a site an admin has turned off, have nowhere to be fetched from, so a fetch leaves them as
they are. A model that had several print profiles comes back with the files a fresh import of its link would bring;
import the other profiles' links again to add them.

Either way the work runs in the background with a bar at the bottom of the app, which can be stopped at any time, and
a notification says how it went. A library's worth of re-imports asks a lot of the sites, so Thingport fetches one
model at a time, and stops when a site asks it to wait, has no downloads left for the day, turns the sign-in down or
blocks it -- start it again later for the rest.

The repair is also in **Models**, behind the cog on the panel on the left, under **Repair**, which checks on demand
and says so when every model has its files.

A model that still has its model files but lost some of its [supporting files](supporting-files.md#when-a-file-is-missing)
isn't counted as broken, and never brings up the repair on its own. The repair's **Supporting files** tab counts them
across the library, split into those that can come back and those that can't, and offers two runs, with the same bar,
stop and notification:

- **Restore missing files.** Each site that lists its files is asked again for the missing ones alone, model by model,
  within the limit an admin set for a site's files. Files that came in a site's zip (MakerWorld, Cults3D and the other
  zip sites) are counted apart: restore those from each model's page, as that downloads the zip again.
- **Remove missing entries.** The entries of files that can't come back (ones you added, ones from a site that can't
  give them again, or ones past the limit an admin set for a site's files) are removed. Files that are there are never
  touched.

A repair of a model's own files keeps the entries of supporting files its site gave, so a restore can fill them later.
A model with no 3D files, only a CAD file or a script from a site, is repaired by asking the site for those files again;
when the site no longer has its CAD file, the repair says so rather than downloading the model again.

## How much space it takes

**Administration → Overview** shows the disk space Thingport uses, split into model files, pictures and previews, and
other generated files. **Administration → Storage** splits it by kind and frees up what isn't needed: see
[disk space](#disk-space). [System Health](../guides/system-health.md) warns when the storage folder runs low on space
or can't be written to.

The storage folder is the `thingport_storage` volume, mounted at `/app/storage` in the `thingport` container (`backend` on the two-container setup).

Four hidden folders in it are Thingport's own: `.backups`, for [backups](../guides/backups.md) with no folder of their
own, `.restore`, while one is restored, `.staging`, where uploads, imports and copies wait to be put in place (placed
by a rename on the same disk, never copied), and `.migrate`, for migrations. A copy you make yourself can skip
only `.staging`, which is cleared when Thingport starts. `.migrate` can hold models that weren't filed yet, and
`.restore` the files of a restore that isn't finished.

Adding, moving and removing a model's files is all or nothing. When Thingport stops or crashes part-way through, its
next start finishes what was saved and undoes what wasn't: a move of a model's files is put back where its records
say, and a file it can't safely put back is left where it is and counted in [System Health](../guides/system-health.md).
A repair swaps a model's missing files for the downloaded ones in one step: a crash leaves either the old plates or the
new ones, never part of each.
