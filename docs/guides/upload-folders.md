# Upload a folder

Pick a folder on your computer and Thingport uploads everything in it, recreating its folder tree. This is the easiest
way to bring in an organized library from the browser. Your originals stay where they are.

## Step by step

1. Click **Add** at the top right, then **Upload folder**.
2. Pick the folder. You pick one folder at a time; everything inside it, however deep, comes along. Your browser may
   ask you to confirm uploading that many files. That's the browser checking, not Thingport.
3. If two or more of its files could each be a model, Thingport asks how to import them, with the same **Import as**
   dialog as [several files](upload-files.md#upload-several-files-at-once): **Per folder**, **Per file** or **One
   model**, and a line counting what each makes.

   ![Choosing how to import a folder](images/import-as.png)

4. Keep the tab open until you see **Uploaded N models**. Models upload one after another, so a big tree takes a while.

The folder you picked becomes a folder in Thingport too. To put the whole tree inside an existing folder, open that
folder on the **Models** page before you upload.

Hidden files and system clutter (anything starting with a dot, `.DS_Store`, `Thumbs.db`, `desktop.ini`) are skipped.

## Per file

Every model file becomes its own model, named after the file, and every directory becomes a folder. Text files, PDFs,
images and other files that can't be a model on their own are skipped, and one toast names them.

```text
Miniatures/                         Folders: Miniatures › Dragons, Miniatures › Knights
  Dragons/red dragon.stl     →      Models:  "red dragon", "green dragon" in Dragons
  Dragons/green dragon.stl                   "knight" in Knights
  Knights/knight.stl
```

A `.gltf` takes the `.bin` and textures beside it and below it, so they don't become models or photos of their own.

## Per folder

Each folder that holds a model file becomes **one** model, named after the folder:

- its STL, 3MF, STEP, OBJ and glTF files become the model's plates; a `.gltf` is packed with the `.bin` and textures
  it uses into one `.glb`
- the folders inside it that hold no model file join it, keeping their names: a `docs` or `photos` folder stays a
  folder of the model
- its images (PNG, JPG, WebP or BMP, up to 8 MB) become the model's photos, and the first one becomes the thumbnail
  if the model files don't carry one
- everything else, like a PDF manual, a readme or slicer settings, is kept with the model as a supporting file

The folders above it become folders in Thingport.

```text
Printer Upgrades/                    Folder: Printer Upgrades
  Cable Chain/chain link.stl   →     Models: "Cable Chain" with 2 plates and 1 photo
  Cable Chain/end mount.stl                  "Fan Duct" with 1 plate and print settings.txt kept with it
  Cable Chain/photo.png
  Fan Duct/fan duct.3mf
  Fan Duct/print settings.txt
```

A few details worth knowing:

- If model files sit directly in the folder you picked, that folder itself becomes the model.
- Folders side by side never join: `Model/STL/` and `Model/Images/` aren't one model. A file in no model's folder is
  skipped, and named.
- This is the right choice for downloads from model sites that you unpacked into a folder each. Every download ends up
  as one tidy model.

## One model

Everything you picked goes into one model, named after the folder, each file keeping its folder inside it.

## ZIPs inside the folder

A ZIP or TAR that sits with a model's files is kept with that model, as a file. One that no model takes, such as a
folder of downloads, is opened on the server like [an uploaded ZIP](upload-files.md#upload-a-zip), and its models go in
the folder where it was.

## Uploading the same folder again

Thingport reuses the folders it already made for that tree, so you won't get a second **Printer Upgrades** folder.
The models are added again though, with " (2)" after their names. To add new models to an imported tree, upload just
the new subfolder, with the matching folder open on the **Models** page.

## Big libraries

Folder upload sends its files from your browser and needs the tab open until it finishes. For tens of thousands of files, or a
library that already lives on your server or NAS, use the [consume folder](consume-folder.md) instead. It does the
same job on the server, with no browser involved.

Back to the [overview of ways to bring in your library](existing-library.md).
