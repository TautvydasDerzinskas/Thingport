# 3D previews

Check what a file actually is before you slice it. Every model page has an interactive 3D viewer that runs in your
browser, so there's nothing to install.

- **Formats:** STL, 3MF, OBJ, STEP and glTF (`.glb`, or a `.gltf` with its files), glTF with its own materials and
  textures. LightBurn projects get a picture of their design.
- **Multi-plate 3MF projects** show a thumbnail for every plate, with how many objects each one holds. For 3MF files
  that store their build plate layout, the model viewer loads each plate as you select it. The server may take time
  to prepare a plate when first selected and caches the result for later views.
- **Models with print profiles** list the profiles, the designer's first, and the picked one's plates with each
  plate's print time, filament and colours, rather than each profile as a file.
- **Model colour:** pick the colour the preview is shown in. It's greyed out for a file that carries colours of its
  own.
- **Multicolour models** -- a painted 3MF project, one the
  [customizer](supporting-files.md#models-you-can-generate-again) coloured, or a STEP assembly whose parts carry
  colours -- are shown in their own colours instead. One that came without pictures gets a render in those colours as
  its first picture. Cards show it when [**Model cards**](appearance.md) is set to **Images**; set to **3D renders**,
  they stay in your render colour, so the library still reads as one set.
- **Photos** sit in their own gallery, separate from the printable files. No photos of a print yet?
  [Generate some](#pictures-on-real-surfaces) that look like them.
- **Print quality:** a tick or a warning next to **3D Preview** says whether the files have problems that could spoil
  a print. See [print quality checks](print-quality.md).

## Card thumbnails

Model cards in the library show a small 3D thumbnail, whatever the format: STL, 3MF, OBJ, STEP or glTF. A model with
pictures shows its first one instead, while [**Model cards**](appearance.md) is set to **Images**. A sliced 3MF's own
thumbnail is used when it has no pictures. For other files, admins choose under **Administration → Rendering** how
missing thumbnails are made:

- **Automatic:** rendered in the browser as a card scrolls into view, then saved for everyone.
- **On demand:** a card shows a **Generate preview** button instead.
- **Disabled:** cards show a placeholder. The full viewer still works when the model is opened.

## Pictures on real surfaces

Model sites ask for photos of a print, and most models in a library have none. **Generate**, beside **Add** under
Pictures in the **Edit model** dialog, renders the model on photo-scanned surfaces -- white oak, an oak desk, walnut,
plywood, a worn workbench, a leather pad, a wool mat or a plain studio floor -- lit and reflected by a real room, with
soft shadows, so the pictures read as photos rather than screenshots. Each picture in the shot list has its own angle
(front, side or top) and background, and a model without colours of its own can be shown in a filament colour. They're
added when you save: after the pictures the model has, or first when it has none.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../frontend/src/assets/screenshots/dark/64_model_generate_pictures.png">
  <img src="../../frontend/src/assets/screenshots/light/64_model_generate_pictures.png" alt="Generate pictures in the Edit model dialog: a keychain rendered on white oak from the front, on a leather pad from the side and on a wool mat from the top" width="100%">
</picture>

[Studio](../guides/studio.md)'s **Save to Thingport** can add them to a new model too, with **Add generated pictures**.
Everything is drawn in your browser from scans that ship with Thingport, so it works offline and nothing is sent
anywhere. An assistant connected over MCP can't generate them, as that needs a browser.

## Very detailed models

Models with more than a million triangles can be slow to download and rotate, especially on phones and older
computers. With **Simplify previews** on, under **Administration → Rendering**, the server can reduce the preview mesh
to about a million triangles, keeping the shape to within 1% of the model's size. For previews loaded by build plate,
the server applies this target to each plate's preview mesh.

The first preview of a very large model can take a minute to prepare, and uses the most memory on the server. If
previews fail, check memory in [System Health](../guides/system-health.md).
