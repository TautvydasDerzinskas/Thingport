# Upload files and ZIPs

The quickest way to add a few models you already have. Your original files are left where they are.

**Supported files:** any file you pick. A model (STL, 3MF, STEP/STP, OBJ, glTF as a `.glb`, or a `.gltf` with its
files), a LightBurn project, a sliced print (G-code, a sliced 3MF), an OpenSCAD script or a CAD file (F3D, FreeCAD,
SolidWorks and the like) makes a model on its own; a ZIP or TAR is opened on the server and its files become models. A
picture or a document goes with a model: picked on its own, it's named in a toast as not added. An upload can be up to 512 MB by default
([size limit](#size-limit)).

![What Add opens, with Import, Upload files, Upload folder and the import queue](images/add-menu.png)

## Upload one file

1. Click **Add** at the top right, then **Upload files**.
2. Pick the file.

The model is named after the file (`Benchy.stl` becomes "Benchy") and opens straight in its edit dialog, so you can
fix the title, add tags and notes, and choose a category or folder before you move on. A 3MF that carries a thumbnail, as most
slicer projects do, uses it right away, and so does a G-code or binary G-code file with the preview its slicer
embedded: the card shows it centred, until the model has a picture of its own. For an STL, OBJ, STEP or glTF file, Thingport renders a thumbnail the first time
the model is shown.

A 3MF saved by Bambu Studio, OrcaSlicer and the other Bambu-family slicers, PrusaSlicer or Cura shows its slicer
settings on the model's page, as a print profile: the printer, nozzle, layers, infill, walls and supports, and, from a
Bambu-family project sliced before it was saved, its plates, print time and filament. PrusaSlicer and Cura projects don't
keep slice results, so they show no time or filament.

No photos of the print yet? **Generate** under Pictures in the edit dialog renders the model on photo-scanned surfaces
(oak, walnut, plywood, a workbench, a leather pad, a wool mat or a plain studio floor), lit like a real room. Each
picture gets its own angle and background, and a model without colours of its own can be shown in a filament colour.
The pictures go after the ones the model has, or first if it has none, when you save.

To put new models straight into an existing folder, open that folder on the **Models** page before you upload.

## Upload several files at once

Select several files in the picker. When only one of them can make a model, such as an STL with its PDF and a photo,
they go straight in as one model. When two or more could each be a model, Thingport asks how to import them:

![The Import as dialog: the files, ticked, a choice of One model or Per file, and what it makes](images/import-as.png)

- **One model** puts them all in a single new model, for when the files belong together, like the parts of one print.
  STL, 3MF, STEP, OBJ and glTF files are its plates, in the order you picked them, a photo goes in its gallery, and
  anything else, such as a PDF, is kept with it as a supporting file. The first G-code is the model's prepared print
  and any others are kept beside it as files (a sliced 3MF is a plate, like any 3MF).
- **Per file** makes each file its own model, named after the file. A script or CAD file becomes a model with no 3D
  files, which you can customize or download. An image or a PDF can't make a model on its own: it's skipped, and one
  toast names it.

The line under the choice counts what it makes: models, plates, supporting files and pictures, and what's skipped.
Click **skipped** to see which files those are. Untick a file to leave it out, and the counts follow. Thingport starts on
the choice you made last time.

A model is saved whole or not at all: if the upload fails or the server stops before the model is saved, nothing of it
is left in your library, so upload it again. If only the answer was lost (the page shows an error, but the server had
finished), the whole model is there: check your library before uploading again.

Files a computer leaves behind (`.DS_Store`, the `._` files a Mac adds, `Thumbs.db`, `desktop.ini` and other hidden
files) are left out: they never become a model, nor part of one. [File kinds](../features/file-kinds.md) lists what
Thingport reads each file as. A name keeps what you gave it, less what a disk can't hold: spaces and dots at its end, and
anything past 240 bytes, taken from before the extension. When a model already has a file of that name, the new one is
numbered, as in `Part (2).stl` or `job (2).gcode.3mf`.

Close the dialog, or click **Cancel**, to stop without uploading anything.

## Upload a glTF model

A `.glb` is one file and uploads like any other. A `.gltf` is the scene alone: its shape sits in a `.bin` file and its
textures in images beside it, which is how sites such as Sketchfab hand them out. Pick the `.gltf` together with those
files, or upload the folder they came in. Thingport packs the scene and the files it points at into one `.glb`, so they
become a single model rather than a model and a pile of textures. Files the scene doesn't use, such as a licence, are
attached to it as usual.

A `.gltf` uploaded without its `.bin` is refused, with the name of the file it needs. A missing texture isn't: the
model comes in without it. glTF is measured in metres, so Thingport shows and checks it in millimetres, a thousand times
its number, as it does a print file. Files compressed with Draco don't preview yet.

## Upload a ZIP

Pick a `.zip`, or a `.tar`, `.tar.gz` or `.tgz`, in **Upload files**. It's uploaded and opened on the server, not in your
browser, so a big archive is fine up to the [size limit](#size-limit). Junk an archive picks up on the way (`__MACOSX`,
`.DS_Store`) is left out, and a ZIP that holds nothing but another archive is opened down to it.

When the files inside could become more than one model, the same **Import as** dialog lists them, all ticked, with a
third choice where the ZIP has folders:

- **One model**, named after the ZIP. Each file keeps its folder inside the model, so `docs/assembly.pdf` stays in
  `docs`.
- **Per folder**: each folder that holds a model file becomes a model named after it, with the folders inside it that
  hold none (`docs`, `photos`). The folders above it become folders in Thingport. Thingport starts on this one when two
  or more folders each hold a model.
- **Per file**: each model file becomes a model, in folders matching the ZIP's.

A ZIP that holds one model goes straight in. The import runs on the server, so you can leave the page: the bell says
when it's done, and what wasn't added. A ZIP inside the ZIP is kept as a file of its model. A 7z or RAR archive isn't
opened: unpack it first.

## When something goes wrong

- **"The file isn't a zip or tar archive"** means the archive is damaged, or is something else with a `.zip` name.
- **"This upload has expired"** means the dialog stayed open for over an hour: upload the ZIP again.

## Size limit

An upload can carry up to 512 MB: one file, or all the files of one model together, since a model's files go up as one
upload. Imports from sites and the [consume folder](consume-folder.md) have the same limit for each file. A copy from a
[connected instance](connected-instances.md) has it for all of the model's files together.

To change it, the server admin sets `UPLOAD_MAX_MB` in `.env`, in megabytes, then runs `docker compose up -d`. Both parts
of Thingport read it: the web server, which takes in uploads, and the backend, which checks each file. A value
that isn't a whole number from 1 up is ignored, and 512 is used.

```env
UPLOAD_MAX_MB=2048
```

A compose file from before this setting doesn't pass it to Thingport, and `docker compose pull` doesn't update the
compose file. Add it to the `environment:` list of the `thingport` service (of both `backend` and `frontend` on the
two-container setup), as the current [docker-compose.deploy.yml](../../docker-compose.deploy.yml) has it, before
`docker compose up -d`:

```yaml
- UPLOAD_MAX_MB=${UPLOAD_MAX_MB:-512}
```

A [reverse proxy](reverse-proxy.md) in front of Thingport has a limit of its own, and has to allow at least as much.
`IMPORT_MAX_MB`, the backend's older setting, still works and wins where both are set, but changes the backend alone.

Next: [upload a whole folder](upload-folders.md), or go back to the
[overview of ways to bring in your library](existing-library.md).
