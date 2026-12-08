// The `thingport` object a dashboard widget's or a tool's script is called with, as the script's author sees it.
//
// This file is the SDK's public face and the one place it's described. buildWidgetSdk and buildToolSdk are declared to
// return these types, so the compiler holds the code to what is written here, and scripts/sync-sdk-docs.mjs writes
// the reference from it: docs/developers/sdk-reference.md, the guides the MCP tools hand an AI assistant, and the
// thingport.d.ts a script's author can type-check against. So it holds types only and imports nothing, and a change
// here is a change to the docs: run `npm run sdk:sync` at the repository's root.
//
// The comments are the reference's text. A member of the root interfaces names its section with `@group`; `@param`,
// `@returns` and `@example` are shown as they're written, the example as JavaScript.

// --- What the SDK hands over -----------------------------------------------------------------------------------------

/** Thingport's colours and font, as the theme the user has on shows them. */
export interface SdkTheme {
  /** Which theme is on. */
  mode: "light" | "dark";
  /** The accent colour the user picked. */
  primary: string;
  /** What reads on `primary`: white for most accents, dark for light ones such as amber. Text and icons on an
   *  accent-filled button take this, never `paper`, which is dark in the dark theme. */
  primaryContrast: string;
  /** The page behind the panels and windows. */
  background: string;
  /** The surface of a panel, a window or a card. */
  paper: string;
  /** Body text. */
  text: string;
  /** Quieter text: hints, captions, counts. */
  textSecondary: string;
  /** Lines and borders. */
  divider: string;
  /** Something failed. */
  error: string;
  /** Something needs a look. */
  warning: string;
  /** Something worked. */
  success: string;
  /** Something waiting, or to know about. */
  info: string;
  /** The font stack Thingport's own text is set in. */
  fontFamily: string;
}

/** A size in pixels. */
export interface SdkSize {
  width: number;
  height: number;
}

/** A dashboard panel's size: pixels, and the grid cells it covers. */
export interface WidgetSize extends SdkSize {
  /** Columns of the dashboard's grid, which is 12 wide on a wide screen. */
  cols: number;
  /** Rows of the grid, each 64 px tall with 16 px between them. */
  rows: number;
}

/** A language Thingport has. */
export interface SdkLanguage {
  /** Its code, as `language` gives it: `"en"`, `"lt"`. */
  code: string;
  /** Named in itself ("Lietuvių"), so it reads from any language. */
  label: string;
  /** Named in English. */
  englishName: string;
}

/** A model in the user's library. */
export interface SdkModel {
  id: string;
  name: string;
  description: string | null;
  tags: string[];
  /** A picture of it, an address an `<img>` can show. */
  thumbnail: string | null;
  /** Its 3D files (plates), in order. */
  files: SdkModelFile[];
  /** How many files are kept beside it that aren't plates, so a list can be narrowed without asking for each. */
  relatedCount: number;
  /** Brought by a tool from the repository: it can be read, not changed. */
  toolOwned: boolean;
  /** When it was added, as an ISO 8601 date. */
  createdAt: string | null;
}

/** One of a model's 3D files. */
export interface SdkModelFile {
  id: string;
  /** Its file name, with the extension: unique within its folder, not the whole model. */
  name: string;
  /** The folder of the model it's in, levels joined by "/" ("USB C version/Handles"); null at the top. A copy of the
   *  model keeps it, as it does the name. */
  folder: string | null;
  /** In bytes. */
  size: number;
  /** An address it can be read from as the user, e.g. by `fetch`. */
  url: string;
  /** The print profile this file is, where it's one: as Thingport read it from the provider's page and the 3MF, so it
   *  costs no request to the provider. Null for a file that isn't a profile, or one not read yet. */
  profile: SdkPrintProfile | null;
}

/** A print profile, as a model's page shows it. */
export interface SdkPrintProfile {
  /** The provider's id for it, the same in every copy of the model; null for a file whose own 3MF names the filaments. */
  id: string | null;
  /** Its title, as the provider or the 3MF names it. */
  name: string | null;
  /** The printer it's set up for ("Bambu Lab P1S"). */
  printer: string | null;
  /** Each filament it prints with, once, in the order the slicer has them. */
  filaments: SdkFilament[];
  /** Its build plates, numbered from 1, with the filaments each uses. */
  plates: { index: number; name: string | null; filaments: SdkFilament[] }[];
}

/** A filament a print profile uses. Unknown facts are null. */
export interface SdkFilament {
  /** The material, as the profile names it: "PLA", "PETG-CF". */
  type: string | null;
  /** "#RRGGBB". */
  color: string | null;
  /** How much the profile, or the plate, uses. */
  grams: number | null;
  /** Who makes it, where the profile says ("Bambu Lab"). */
  brand: string | null;
}

/** What a file is, by Thingport's table of file kinds: a 3D mesh, a laser project, a sliced print, a CAD source, an
 *  OpenSCAD script, a picture, a document, a licence, an archive and so on. Anything it doesn't know is `"other"`. */
export type SdkContentKind =
  | "mesh"
  | "laser"
  | "sliced"
  | "cad"
  | "script"
  | "picture"
  | "document"
  | "licence"
  | "archive"
  | "scene-part"
  | "cg-scene"
  | "program"
  | "junk"
  | "other";

/** A file kept beside a model rather than being one of its plates: a generator script, a readme, a diagram. */
export interface SdkRelatedFile {
  id: string;
  name: string;
  /** Its MIME type. */
  type: string;
  /** In bytes. */
  size: number;
  url: string;
  /** What the file is, e.g. `"script"` or `"document"`; null from a Thingport too old to say. */
  contentKind: SdkContentKind | null;
  /** The folder its model's source kept it in, levels joined by "/" (e.g. "Instructions/Printed"); null for none. */
  folder: string | null;
}

/** A page of models. */
export interface SdkModelPage {
  models: SdkModel[];
  /** More models match than this page holds: ask again with a larger `offset`. */
  hasMore: boolean;
  /** How many match in all, where the server counted them. */
  total: number | null;
}

/** What `models.search` finds, as the search box shows it. */
export interface SdkSearchResult {
  models: SdkModel[];
  collections: { id: string; name: string; modelCount: number }[];
  tags: { tag: string; count: number }[];
}

/** One of the user's collections. */
export interface SdkCollection {
  id: string;
  name: string;
  description: string | null;
  tags: string[];
  modelCount: number;
  /** A tool's own collection, which can't be saved into. */
  toolOwned: boolean;
}

/** A file to save or hand over: its name, with the extension, and its content. */
export interface SdkFileInput {
  /** E.g. `"bin-2x3.stl"`. */
  name: string;
  /** The content. A string is saved as UTF-8 text. */
  data: Blob | ArrayBuffer | ArrayBufferView | string;
  /** Its MIME type. Left out, a `Blob`'s own type is used, else `application/octet-stream`. */
  type?: string;
}

/** Which models a list holds, and which page of them. */
export interface SdkModelQuery {
  /** Words to search for, as the models page searches. */
  q?: string;
  /** Only models with every one of these tags. */
  tags?: string[];
  /** Only the models in this collection. */
  collectionId?: string;
  /** How many to return: 1 to 200, 50 when left out. */
  limit?: number;
  /** How many to skip, for the next page. */
  offset?: number;
}

/** A page of a collection's models. */
export interface SdkPage {
  /** How many to return: 1 to 200, 50 when left out. */
  limit?: number;
  /** How many to skip, for the next page. */
  offset?: number;
}

/** A model to make. */
export interface SdkNewModel {
  name: string;
  description?: string;
  tags?: string[];
  /** A collection to save it into. */
  collectionId?: string;
  /** Its files, each a plate. At least one. */
  files: SdkFileInput[];
}

/** A collection to make. */
export interface SdkNewCollection {
  name: string;
  description?: string;
  tags?: string[];
}

/** What a confirmation asks. */
export interface SdkConfirmOptions {
  title?: string;
  message: string;
  /** The confirming button's label: "Confirm" when left out, or "Delete" for a destructive one. */
  confirmLabel?: string;
  /** Shows the confirming button in the error colour, for something that can't be undone. */
  destructive?: boolean;
}

/** What Thingport's question dialog (`ui.prompt`) asks. */
export interface SdkPromptOptions {
  title: string;
  /** A line under the title. */
  message?: string;
  /** A model to show under the title, by its picture and name: one the user can open. */
  model?: string;
  /** The text box's label. */
  label?: string;
  placeholder?: string;
  /** What's in the box to start with. */
  value?: string;
  /** Words a click adds to the end of the text, such as "Colour: ", for a reply that has a usual shape. */
  suggestions?: string[];
  /** The answering button's label: "OK" when left out. */
  confirmLabel?: string;
  /** A second button that answers with no text, such as "Skip"; without it, there's only the answering button. */
  skipLabel?: string;
  /** The longest answer, 2,000 characters when left out (at most 10,000). */
  maxLength?: number;
}

/** How a toast looks. */
export type SdkSeverity = "success" | "info" | "warning" | "error";

/** What a toast can carry besides its message. */
export interface SdkToastOptions {
  /**
   * A model's id: the toast gets an Open button that leaves for the model's page, as `ui.openModel` does, and stays
   * up longer so it can be reached. Pass it whenever the toast says a model was saved or changed. An older Thingport
   * instance shows the message without the button.
   */
  openModel?: string;
  /** Label for a button opening the calling tool's window. Available from its commands and model page parts. */
  openWindow?: string;
}

/** A model a tool from the repository brings, as `toolModels()` lists it. */
export interface SdkToolModel {
  /** What the tool's metadata calls it. */
  key: string;
  name: string;
  /** The page it's imported from, for one that isn't a file in the tool's folder. */
  source: string | null;
  /** The user's copy, to read with `models`; null while it isn't here. */
  printId: string | null;
}

/** What `fetchToolModels` brought, and what it couldn't. */
export interface SdkToolModelsFetched {
  /** The keys that are here now. */
  ready: string[];
  /** The rest, each with the provider's own reason, a daily download limit included. */
  failed: { key: string; reason: string }[];
}

// --- The libraries ---------------------------------------------------------------------------------------------------

/** A library with types of its own, which this file doesn't repeat: see its own documentation. */
export type ExternalLibrary = any;

/** What `library(name)` hands over, by name. */
export interface SdkLibraries {
  /**
   * [Three.js](https://threejs.org/docs/), the copy Thingport draws models with, plus `mergeGeometries` and
   * `mergeVertices` from its `BufferGeometryUtils`.
   *
   * @example
   * const THREE = await thingport.library("three");
   * const box = new THREE.BoxGeometry(20, 20, 20);
   */
  three: ExternalLibrary;
  /**
   * [opentype.js](https://opentype.js.org/): reads a TTF or OTF and gives a glyph's real outline, counters and all.
   *
   * @example
   * const opentype = await thingport.library("opentype");
   * const font = opentype.parse(await file.arrayBuffer());
   */
  opentype: ExternalLibrary;
  /**
   * [Manifold](https://manifoldcad.org/docs/jsapi/), started and ready: solid modelling whose results stay
   * watertight, with the 2D cross-sections and offsetting that go with it.
   *
   * @example
   * const { Manifold } = await thingport.library("manifold");
   * const ring = Manifold.cylinder(4, 20, 20, 64).subtract(Manifold.cylinder(4, 16, 16, 64));
   * const mesh = ring.getMesh();
   */
  manifold: ExternalLibrary;
  /** The typefaces Thingport carries, each fetched the first time anything asks for it. */
  fonts: SdkFonts;
  /** OpenSCAD, built for the browser, and the 3MF writer that goes with it. */
  openscad: SdkOpenscad;
}

/** A library's name, as `library()` takes it. */
export type SdkLibraryName = keyof SdkLibraries;

/** A typeface `library("fonts")` offers. */
export interface SdkFont {
  /** What `bytes` and `load` take. */
  id: string;
  /** Its name, to show. */
  name: string;
  /** The kind of face it is, for a picker to group by: "Sans", "Serif", "Script"… */
  group: string;
}

/**
 * The typefaces Thingport carries, under the Open Font License. They are all static faces: a variable font's outlines
 * are only right once its deltas are applied, which opentype.js doesn't do.
 */
export interface SdkFonts {
  /**
   * Every typeface, in the order a picker should show them.
   *
   * @example
   * const fonts = await thingport.library("fonts");
   * select.append(...fonts.list.map((font) => new Option(font.name, font.id)));
   */
  list: readonly SdkFont[];
  /**
   * The font file itself.
   *
   * @param id One of `list`'s ids.
   * @returns The TTF's bytes.
   * @example
   * const ttf = await fonts.bytes("pt-sans");
   */
  bytes(id: string): Promise<ArrayBuffer>;
  /**
   * The font parsed by opentype.js, the same `Font` every widget and tool asking for it gets.
   *
   * @param id One of `list`'s ids.
   * @returns An opentype.js `Font`.
   * @example
   * const font = await fonts.load("bebas-neue");
   * const path = font.getPath("HELLO", 0, 0, 72);
   */
  load(id: string): Promise<ExternalLibrary>;
}

/** A parameter an OpenSCAD script offers, as OpenSCAD's own customizer describes it. */
export interface ScadParameter {
  name: string;
  /** The `/* [Group] *\/` heading it was declared under; "Parameters" for the ones before any heading. */
  group: string;
  type: "number" | "string" | "boolean" | "vector" | string;
  /** The value the script gives it. */
  initial: unknown;
  /** The comment above the declaration, which explains it. */
  caption?: string;
  min?: number;
  max?: number;
  step?: number;
  /** Where the declaration ends in `// [a, b, c]`: a choice rather than free entry. */
  options?: { name: string; value: unknown }[];
  /**
   * A control OpenSCAD has no word for, in the spelling of MakerWorld, whose scripts use them. `"color"` holds a
   * `"#rrggbb"` (declared with `// color`). `"font"` holds a typeface's name (`// font`), of which only the ones in
   * `library("fonts")` are there to draw with; any other comes out in the plainest. `"file"` holds the name of a file
   * the script reads (declared with a default called `default.png`, `.svg` or `.stl`), passed to `render()` in `files`;
   * until there is one the script gets a plain stand-in.
   */
  widget?: "color" | "font" | "file";
  /** For a `"file"` widget, the file's extension: `".png"`, `".svg"` or `".stl"`. */
  accept?: string;
}

/** What an OpenSCAD script offers. */
export interface ScadParameters {
  title: string;
  parameters: ScadParameter[];
}

/** The formats a render can come back as. `"mesh"` is the geometry alone, with no file built from it. */
export type ScadFormat = "3mf" | "mesh" | "stl" | "obj" | "off" | "amf";

/** How to render a script. */
export interface ScadRenderOptions {
  /** By parameter name, as `parameters()` gives them. Anything left out keeps the script's own value. */
  parameters?: Record<string, unknown>;
  /** The files the script reads, by the name a `"file"` parameter was set to, or as `includedFiles()` gives them. */
  files?: Record<string, Uint8Array | string>;
  /** `"3mf"` when left out. */
  format?: ScadFormat;
  /** The title written into a 3MF, which slicers show. Ignored by the other formats. */
  name?: string;
  /** Cancels the render: the worker running it is let go there and then. */
  signal?: AbortSignal;
}

/** What a render produced: the file, and everything the engine said while making it. */
export interface ScadRender {
  bytes: Uint8Array;
  /**
   * Warnings and errors, in the order they were printed. A typeface Thingport doesn't carry isn't among them: it comes
   * out in the plainest without a word.
   */
  log: string[];
  /** Seconds the engine spent. */
  seconds: number;
  /** The geometry behind the bytes, for the formats Thingport builds itself (3MF and mesh). */
  mesh?: SdkMesh;
}

/** A triangle mesh, in millimetres. */
export interface SdkMesh {
  /** Flat x, y, z triples. */
  vertices: Float64Array;
  /** Flat vertex-index triples. */
  triangles: Uint32Array;
  /** The distinct colours the script gave the model, as `"#rrggbb"`; absent where it never coloured it. */
  palette?: string[];
  /** One entry per triangle, indexing `palette`. Present whenever `palette` is. */
  colors?: Uint16Array;
  /** The `palette` entry standing in for the faces the script never coloured, where it coloured some. */
  uncolored?: number;
}

/** One of the things a 3MF holds. */
export interface ThreeMfPart {
  mesh: SdkMesh;
  /** What a slicer's object list calls it. A count belongs here, "8x8 Core Tile x4", since a 3MF holds one copy of a
   *  shape however many are wanted. */
  name?: string;
  /** Millimetres from the origin. Left out, the part stays where its mesh is, so several land on top of each other:
   *  see `layoutRow`. */
  at?: { x: number; y: number; z?: number };
}

/**
 * OpenSCAD itself, built for the browser, for the models that came with the script they were generated from. A render
 * runs in a worker, so the page keeps drawing, and nothing leaves the browser: the script, the parameters and the
 * result stay in the tab until something saves them. A script may `include` the libraries in `libraries`.
 */
export interface SdkOpenscad {
  /**
   * What parameters a script offers, read by OpenSCAD itself, so it's the list the script's author saw. That includes
   * the ones a script declares below its first `{`, which OpenSCAD alone wouldn't read but a site's customizer may.
   *
   * @param source The script's text.
   * @example
   * const openscad = await thingport.library("openscad");
   * const { parameters } = await openscad.parameters(source);
   */
  parameters(source: string): Promise<ScadParameters>;
  /**
   * The model a script makes of a given set of parameters.
   *
   * @param source The script's text.
   * @param options The parameters, the format and a signal to cancel it.
   * @returns The file, the engine's log and the time it took. A 3MF unless `format` says otherwise.
   * @example
   * const { bytes, log } = await openscad.render(source, { parameters: { width: 60 }, name: "Box" });
   * thingport.download({ name: "box.3mf", data: bytes });
   */
  render(source: string, options?: ScadRenderOptions): Promise<ScadRender>;
  /**
   * The `.scad` files a script includes or uses, and what those include in turn, ready for `render()`'s `files`. A
   * script that came with a model often needs the others kept beside it.
   *
   * @param source The script's text.
   * @param read Reads a file by its name, without any folder; resolves to null when there's no such file.
   * @returns Each file's text, by the path the script asks for it by. What `read` couldn't find is left out, and the
   * render's log says so.
   * @example
   * const files = await openscad.includedFiles(source, async (name) => {
   *   const file = related.find((candidate) => candidate.name === name);
   *   return file ? thingport.models.relatedText(id, file.id) : null;
   * });
   * const { bytes } = await openscad.render(source, { files });
   */
  includedFiles(source: string, read: (fileName: string) => Promise<string | null>): Promise<Record<string, string>>;
  /** The OpenSCAD libraries a script may include, by folder name. */
  libraries: string[];
  /** How many renders to have in flight at once: one fewer than the machine has cores, from one to four. */
  concurrency: number;
  /**
   * One mesh, or several named parts, as the bytes of one 3MF file.
   *
   * @param input A mesh, or a list of parts to place side by side (see `layoutRow`).
   * @param options The model's name, which slicers show.
   * @example
   * const file = openscad.writeThreeMf(openscad.layoutRow([{ mesh: a, name: "Lid" }, { mesh: b, name: "Box" }]));
   */
  writeThreeMf(input: SdkMesh | ThreeMfPart[], options?: { name?: string }): Uint8Array;
  /**
   * Lays parts out in a row, in the order given, each standing on z = 0, so a 3MF of them doesn't have them inside
   * one another.
   *
   * @param parts The parts to place.
   * @param options `gap`: millimetres between them, 5 when left out.
   * @returns The same parts, each with an `at`.
   */
  layoutRow(parts: ThreeMfPart[], options?: { gap?: number }): ThreeMfPart[];
  /**
   * A mesh's bounding box, in millimetres.
   *
   * @example
   * const { min, max } = openscad.meshBounds(mesh);
   * const width = max[0] - min[0];
   */
  meshBounds(mesh: SdkMesh): { min: [number, number, number]; max: [number, number, number] };
}

// --- The parts the object is made of ---------------------------------------------------------------------------------

/** The user's library, as the app itself reaches it: as the user, through Thingport's own API. */
export interface SdkModels {
  /**
   * A page of the library's models, newest first.
   *
   * @param options What to narrow it to, and which page.
   * @example
   * const { models, hasMore } = await thingport.models.list({ tags: ["gridfinity"], limit: 20 });
   */
  list(options?: SdkModelQuery): Promise<SdkModelPage>;
  /**
   * The best matches for a search, as the search box finds them: models, collections and tags.
   *
   * @param q The words to look for.
   * @example
   * const { models, tags } = await thingport.models.search("benchy");
   */
  search(q: string): Promise<SdkSearchResult>;
  /**
   * One model.
   *
   * @param id The model's id.
   * @example
   * const model = await thingport.models.get(id);
   */
  get(id: string): Promise<SdkModel>;
  /**
   * One of a model's 3D files.
   *
   * @param id The model's id.
   * @param fileId One of its `files`; the first when left out.
   * @returns The file's bytes. Throws when the model has no such file, or when the file is missing from storage.
   * @example
   * const stl = await thingport.models.file(model.id);
   */
  file(id: string, fileId?: string): Promise<ArrayBuffer>;
  /**
   * The files kept beside a model that aren't plates: the script it was generated from, a readme, a diagram.
   *
   * @param id The model's id.
   * @example
   * const scad = (await thingport.models.relatedFiles(id)).find((file) => file.name.endsWith(".scad"));
   */
  relatedFiles(id: string): Promise<SdkRelatedFile[]>;
  /**
   * One of those files, as text.
   *
   * @param id The model's id.
   * @param fileId One of its `relatedFiles`.
   * @example
   * const source = await thingport.models.relatedText(id, scad.id);
   */
  relatedText(id: string, fileId: string): Promise<string>;
  /**
   * Makes a model of the files given, in a collection when one is given. Each goes where its kind says: model files
   * are its plates (with none, its laser and sliced files), a picture goes in its gallery and the rest are kept beside
   * them. With no plate, a script or CAD file makes a model with no plates; files none of which can make a model on
   * their own, such as only PDFs or pictures, are refused, named.
   *
   * @param input Its name, description, tags, collection and files.
   * @returns The new model.
   * @example
   * const model = await thingport.models.create({
   *   name: "Cube 20 mm",
   *   tags: ["generated"],
   *   files: [{ name: "cube-20.stl", data: stl }],
   * });
   */
  create(input: SdkNewModel): Promise<SdkModel>;
  /**
   * Adds files to a model, each where its kind says: a model, laser or sliced file becomes a plate, a picture (PNG, JPEG,
   * WebP) up to 8 MB goes to its gallery, and anything else is kept beside its plates as a related file. Junk such as
   * `.DS_Store` is left out, and so is a file that can't go in while others do (a picture the gallery can't read, a
   * glTF scene missing a file it names): the model returned shows what went in.
   *
   * @param id The model's id.
   * @param files The files to add.
   * @returns The model as it is now.
   */
  addFiles(id: string, files: SdkFileInput[]): Promise<SdkModel>;
  /**
   * Adds files to a model as related files, kept beside its plates: a README, a guide, a script, a G-code. A name
   * another of its files has gets a number, and none of them becomes a plate or the model's prepared print. Each file
   * goes in on its own: one that can't be saved is in `failed`, by its place in `files` (`index`, as two files may
   * share a name), and the others are added all the same, so send only those again. One with `maybeSaved` failed in a
   * way that doesn't say it wasn't saved (the server erred or timed out, or an earlier try of it is still being
   * saved): wait for that try to settle, as a file still being saved isn't among the model's files yet, then look for
   * it there before sending it again, as one sent again is saved beside it under a numbered name. When none of them can be added, it throws
   * instead: the error of one whose outcome is unknown (so it may be saved), else the first one's. A network error, or an
   * answer that couldn't be read, is thrown as it is, with no answer for each file: any of them may have been saved, or
   * still be being saved, so wait for that to settle as above before looking for them among the model's files, and only
   * then send one again. It also throws when the files went in
   * but the model couldn't be read after them, naming the files added, so they aren't sent again: that error carries
   * `added` (`{ index, name }` of each) and `failed`, as it'd have been returned.
   *
   * @param id The model's id.
   * @param files The files to add.
   * @returns The model as it is now, and the files that couldn't be added with why.
   * @example
   * const { model, failed } = await thingport.models.addRelatedFiles(id, [{ name: "settings.txt", data: "0.2 mm" }]);
   * if (failed.length) console.warn(failed.map((file) => `${file.name}: ${file.error}`).join("\n"));
   */
  addRelatedFiles(
    id: string,
    files: SdkFileInput[],
  ): Promise<{ model: SdkModel; failed: { index: number; name: string; error: string; maybeSaved?: true }[] }>;
  /**
   * Adds pictures (PNG, JPEG, WebP) to a model's gallery. The first becomes its cover in place of the render.
   *
   * @param id The model's id.
   * @param images The pictures.
   * @returns The model as it is now.
   * @example
   * const png = await new Promise((done) => canvas.toBlob(done));
   * await thingport.models.addImages(model.id, [{ name: "cover.png", data: png }]);
   */
  addImages(id: string, images: SdkFileInput[]): Promise<SdkModel>;
  /**
   * Replaces one of a model's plates with a new model, laser or sliced file, in the same place in its order. Any other
   * file throws before anything is saved, as it can't be a plate; add it with `addRelatedFiles`.
   *
   * @param id The model's id.
   * @param fileId The file to replace, one of its `files`.
   * @param file The new file.
   * @returns The model as it is now.
   */
  replaceFile(id: string, fileId: string, file: SdkFileInput): Promise<SdkModel>;
  /**
   * Changes a model's name, description or tags. Only what's given changes; `tags` replaces the list.
   *
   * @param id The model's id.
   * @param patch What to change.
   * @returns The model as it is now.
   * @example
   * await thingport.models.update(model.id, { tags: [...model.tags, "printed"] });
   */
  update(id: string, patch: { name?: string; description?: string; tags?: string[] }): Promise<SdkModel>;
  /**
   * Leaves for the model's page. A tool's window closes first.
   *
   * @param id The model's id.
   */
  open(id: string): void;
}

/** The user's collections. */
export interface SdkCollections {
  /**
   * The user's collections, without the built-in Favourites and Browsing History.
   *
   * @example
   * const collections = await thingport.collections.list();
   */
  list(): Promise<SdkCollection[]>;
  /**
   * One collection.
   *
   * @param id The collection's id.
   */
  get(id: string): Promise<SdkCollection>;
  /**
   * Makes a collection.
   *
   * @param input Its name, description and tags.
   * @returns The new collection.
   * @example
   * const shelf = await thingport.collections.create({ name: "Labels" });
   */
  create(input: SdkNewCollection): Promise<SdkCollection>;
  /**
   * A page of the models in a collection, newest first.
   *
   * @param id The collection's id.
   * @param options Which page.
   * @example
   * const { models } = await thingport.collections.models(id, { limit: 10 });
   */
  models(id: string, options?: SdkPage): Promise<SdkModelPage>;
  /**
   * Puts models from the library into a collection.
   *
   * @param id The collection's id.
   * @param modelIds The models to put in.
   */
  add(id: string, modelIds: string[]): Promise<void>;
  /**
   * Takes models out of a collection. They stay in the library.
   *
   * @param id The collection's id.
   * @param modelIds The models to take out.
   */
  remove(id: string, modelIds: string[]): Promise<void>;
}

/** A tool's collections, which can also ask the user to pick one. */
export interface ToolCollections extends SdkCollections {
  /**
   * Asks the user which collection, or for a new one, as a Save dialog would. A dashboard has no such dialog, so a
   * widget saves into a collection its settings name instead.
   *
   * @param options `title`: what the dialog asks.
   * @returns The collection, or `null` when the user cancels.
   * @example
   * const collection = await thingport.collections.pick({ title: t("save.where") });
   * if (!collection) return;
   */
  pick(options?: { title?: string }): Promise<SdkCollection | null>;
}

/** Thingport's own toast and confirmation, in place of `alert` and `window.confirm`. */
export interface SdkUi {
  /**
   * Shows a short message in Thingport's own toast.
   *
   * @param message What to say.
   * @param severity How it looks: `"info"` when left out.
   * @param options `openModel`: a model's id, for an Open button on the toast that leaves for its page. A tool can
   * instead supply `openWindow` with the label for a button opening its own window.
   * @example
   * const model = await thingport.models.create({ name, files });
   * thingport.ui.toast(t("save.done", { name: model.name }), "success", { openModel: model.id });
   */
  toast(message: string, severity?: SdkSeverity, options?: SdkToastOptions): void;
  /**
   * Asks the user to confirm, in Thingport's own dialog.
   *
   * @param options What to ask, and how.
   * @returns Whether they confirmed.
   * @example
   * if (!(await thingport.ui.confirm({ message: t("clear.ask"), destructive: true }))) return;
   */
  confirm(options: SdkConfirmOptions): Promise<boolean>;
  /**
   * Leaves for a model's page, as `models.open` does. A tool's window closes first.
   *
   * @param id The model's id.
   */
  openModel(id: string): void;
}

/** A tool's `ui`, which can also pick a collection, close the window, and work with a model's page. */
export interface ToolUi extends SdkUi {
  /**
   * The same dialog as `collections.pick`.
   *
   * @param options `title`: what the dialog asks.
   * @returns The collection, or `null` when the user cancels.
   */
  pickCollection(options?: { title?: string }): Promise<SdkCollection | null>;
  /**
   * Thingport's model picker: the user's own models, newest first, found as they type.
   *
   * @param options `title`: what the dialog asks. `confirmLabel`: its button, which shows the count after it. `max`:
   * how many can be picked, 1 to 100, 20 when left out; with 1, a click picks straight away.
   * @returns The picked models in the order they were picked, or an empty array when the user cancels.
   * @example
   * const picked = await thingport.ui.pickModels({ title: t("add.title"), confirmLabel: t("add.confirm") });
   */
  pickModels(options?: { title?: string; confirmLabel?: string; max?: number }): Promise<SdkModel[]>;
  /** Closes the tool's window, as `close()` does. In a part of a model's page it does nothing. */
  close(): void;
  /**
   * Opens Thingport's popover beside an element of the tool's, with an empty element for the tool to draw into, the
   * theme on it as CSS variables. It closes on a click outside it, on Escape, or with `close()`, and `draw`'s
   * returned function runs then.
   *
   * @param anchor The element it opens beside, such as the button that opened it.
   * @param draw Draws the popover's content into `root`; may return a cleanup.
   * @param options `placement`: which side of `anchor`, `"bottom"` when left out. `width`: in pixels, 320 when left
   * out.
   * @returns Closes it.
   * @example
   * button.onclick = () => thingport.ui.popover(button, (root) => { root.textContent = "Hi"; });
   */
  popover(
    anchor: Element,
    draw: (root: HTMLElement) => void | (() => void),
    options?: { placement?: "bottom" | "top" | "left" | "right"; width?: number },
  ): { close(): void };
  /**
   * On a model's page, shows the tool's tab in the description box and scrolls to it. Does nothing where the tool has
   * no tab, or off a model's page.
   */
  showTab(): void;
  /**
   * On a model's page, picks one of the model's files, as picking it in the side panel does, so every part follows it.
   *
   * @param fileId One of the model's `files`.
   */
  selectFile(fileId: string): void;
  /** Opens the tool's own window, on the model when there is one. */
  openWindow(): void;
  /**
   * Asks for a line or a few of text in Thingport's own dialog, such as a note to go with something.
   *
   * @param options What to ask, and how.
   * @returns The text, trimmed (`""` from `skipLabel`'s button or an empty box), or `null` when the user closes it.
   * @example
   * const note = await thingport.ui.prompt({ title: t("add.title"), model: modelId, confirmLabel: t("add.confirm"), skipLabel: t("add.skip") });
   * if (note === null) return;
   */
  prompt(options: SdkPromptOptions): Promise<string | null>;
}

/** JSON kept for this user and this tool. */
export interface SdkStorage {
  /**
   * What's kept under a key.
   *
   * @param key 1 to 200 letters, digits, `.`, `-`, `:` and `_`, but not `.` or `..` alone.
   * @returns The value as it was kept, or `undefined` when nothing is.
   * @example
   * const last = (await thingport.storage.get("last")) ?? { width: 40 };
   */
  get(key: string): Promise<any>;
  /**
   * Keeps a value under a key, replacing what was there. At most 1 MB a value as JSON, 20 MB and 2,000 keys a tool.
   *
   * @param key 1 to 200 letters, digits, `.`, `-`, `:` and `_`, but not `.` or `..` alone.
   * @param value Anything JSON can hold.
   * @example
   * await thingport.storage.set("last", { width: 60 });
   */
  set(key: string, value: unknown): Promise<void>;
  /**
   * Forgets a key.
   *
   * @param key The key.
   */
  remove(key: string): Promise<void>;
  /**
   * Every key kept.
   *
   * @example
   * const drafts = (await thingport.storage.keys()).filter((key) => key.startsWith("draft:"));
   */
  keys(): Promise<string[]>;
}

/** Another of the instance's users, as a tool sees them: never their email. */
export interface SdkPerson {
  id: string;
  name: string;
  avatarUrl: string | null;
}

/** One of the entries the tool's users share, as the reader sees it. */
export interface SdkSharedEntry {
  key: string;
  value: any;
  /** Who wrote it. */
  user: SdkPerson | null;
  /** Whether the reader wrote it. */
  mine: boolean;
  /**
   * Whether the reader may change it: their own, or, in a tool that allows helpers, one whose writer lets the people
   * theirs reach change them (`replace` with `owner`).
   */
  editable: boolean;
  /** The model it's about, as its writer has it: another user's id may not be one the reader can open. */
  modelId: string | null;
  /** Whether it lends that model to the people it reaches (`set` with `lend`). Pass it back in `replace`'s `previous`. */
  lend: boolean;
  /** Whether the entry refers to the requested preview, including on an equivalent model copy. */
  previewMatch?: boolean;
  updatedAt: string;
  /** Where it is in the order a read gives: `before` in the next read, for the entries after it. */
  cursor: string;
}

/** A tool's own words for the sharing dialog's helpers choice, each in place of Thingport's general one. */
export interface SdkShareLabels {
  /** Only seeing the user's entries, as "See my prints". */
  see?: string;
  /** Seeing and changing them, as "See and print them". */
  help?: string;
  /** What helpers may do, shown once they're allowed. Say whether models open to them (`lendsModels`). */
  hint?: string;
}

/** Whom the user's shared entries in this tool reach: everyone who can use it, or only `people`. */
export interface SdkAudience {
  everyone: boolean;
  people: SdkPerson[];
  /** Whether those people may change the user's entries too; `null` where the tool doesn't allow helpers. */
  helpers: boolean | null;
  /** Whether the tool can open the user's models to those people: it lends models, and the instance's social features
   *  are on. It leaves `helpers` out, so a sharing dialog can say what allowing them would do: in a tool that allows
   *  helpers, entries open models only while `helpers` is true as well. */
  lendsModels: boolean;
}

/**
 * JSON the tool's users share with each other, such as a print queue a household keeps together. Each entry belongs to
 * whoever wrote it, so a user changes and removes only their own; they all read each other's, unless someone keeps
 * theirs to the people they picked (`share()`). A repository tool can do more, as its metadata's `shared` says:
 * `helpers` lets each user allow the people theirs reach to change them too (never remove them), and `lendModels` lets
 * an entry open the writer's own model to those people while the instance's social features are on; with both, only
 * while the writer lets them change their entries, so taking that back shuts the models at once.
 */
export interface SdkShared {
  /**
   * The entries the user may read, newest first: their own and everyone else's that reach them, 5,000 at most a read.
   * When a read gives that many, there may be more: read again with `before` set to the last one's `cursor`.
   *
   * @param options Use `prefix` to filter by the start of each key, `model` to find entries about that model or any
   * copy of it (the same original or imported from the same page), and `before` to continue after an entry's cursor.
   * To get `previewMatch` on the results, pass `thingport.preview.key` as `preview` along with `model` and the key
   * prefix, which can be an empty string. Use keys of the form `<prefix><writer's model ID>:<preview key>:<suffix>`.
   * @example
   * const queued = (await thingport.shared.list({ prefix: "job:", model: modelId })).filter((e) => !e.mine);
   * @example
   * // Every entry, however many there are.
   * let page = await thingport.shared.list();
   * const all = [...page];
   * while (page.length === 5000) {
   *   page = await thingport.shared.list({ before: page.at(-1).cursor });
   *   all.push(...page);
   * }
   */
  list(options?: { prefix?: string; model?: string; before?: string; preview?: string }): Promise<SdkSharedEntry[]>;
  /**
   * Keeps one of the user's entries, replacing their entry under the key. At most 256 KB a value as JSON, 5 MB and
   * 5,000 entries a user.
   *
   * @param key 1 to 200 letters, digits, `.`, `-`, `:` and `_`, but not `.` or `..` alone.
   * @param value Anything JSON can hold.
   * @param options `model`: the model it's about, one the user can open, so `list({ model })` finds it from that model
   * or any copy of it. `lend`: in a tool whose metadata lends models, whether the entry opens that model (when it's the
   * user's own) to the people their entries reach, to view, download and open in a slicer; `false` when left out. In a
   * tool that allows helpers too, it opens only while the user lets those people change their entries.
   * @example
   * await thingport.shared.set(`job:${id}`, job, { model: modelId, lend: true });
   */
  set(key: string, value: unknown, options?: { model?: string; lend?: boolean }): Promise<void>;
  /**
   * Replaces one of the user's existing entries if its value still matches. Changing its key or store moves it
   * atomically, with the destination store's normal limits. An occupied destination is left alone. Available for saved tools.
   *
   * With `owner`, it changes someone else's shared entry instead, one the reader may change (`editable`): only its value
   * and `lend`, under the same key, never removing it or giving it another model. The entry stays its writer's, so it
   * counts against the writer's space, not the helper's.
   *
   * @param previous The entry the user read, including its original JSON value, and for a shared entry its `lend`: a
   * change to either since then refuses the replacement. Someone else's entry always compares `lend` (`false` when left
   * out); the user's own compares it when it's given.
   * @param next Where to keep the new value, or `null` to delete the entry. A shared entry can name a model the user can
   * open, and `lend` it as `set` does.
   * @param options `owner`: the writer's user id, for their entry. `notify`: with `owner`, a notification for the writer
   * in your words, `key` one of your labels and `values` its placeholders; `{who}` is filled in with the helper's name.
   * `tone` colours its icon.
   * @returns Whether the change succeeded. If the source is gone, has changed, or the move's destination is occupied, returns `false`.
   * @example
   * await thingport.shared.replace(
   *   { key: entry.key, store: "shared", value: entry.value, lend: entry.lend },
   *   { key: entry.key, store: "shared", value: { ...entry.value, status: "printed" }, lend: entry.lend },
   *   { owner: entry.user.id, notify: { key: "notify.printed", values: { name: entry.value.name }, tone: "success" } },
   * );
   */
  replace?(
    previous: { key: string; store: "storage" | "shared"; value: unknown; lend?: boolean },
    next: { key: string; store: "storage" | "shared"; value: unknown; model?: string; lend?: boolean } | null,
    options?: {
      owner?: string;
      notify?: { key: string; values?: Record<string, string | number>; tone?: SdkSeverity };
    },
  ): Promise<boolean>;
  /**
   * Removes one of the user's entries.
   *
   * @param key The key.
   */
  remove(key: string): Promise<void>;
  /**
   * Whom the user's entries reach now.
   */
  audience(): Promise<SdkAudience>;
  /**
   * Opens Thingport's own dialog asking whom the user's entries reach: everyone who can use the tool, or only the
   * people they pick; in a tool that allows helpers, also whether those people may change them.
   *
   * @param labels The tool's own words for the helpers choice.
   * @returns What they chose, or `null` when they closed it.
   */
  share(labels?: SdkShareLabels): Promise<SdkAudience | null>;
  /**
   * Calls `listener` when this tool's shared entries are changed on this page: by its window, a command, or one of its
   * parts of a model's page. A part uses it to show the change at once.
   *
   * @returns A function that stops it.
   * @example
   * const stop = thingport.shared.onChange(() => void draw());
   */
  onChange(listener: () => void): () => void;
}

// --- The object itself -----------------------------------------------------------------------------------------------

/** What a widget's and a tool's `thingport` both have. */
export interface SdkBase {
  /**
   * The element to draw into: the panel or the window, with the HTML already in it. The theme is on it as CSS
   * variables (see `theme`). Draw only inside it; it's emptied when the script stops.
   *
   * @group Basics
   * @example
   * thingport.root.querySelector("h2").textContent = "Hello";
   */
  root: HTMLElement;
  /**
   * A CSS selector for `root`, unique on the page, to scope styles to it.
   *
   * @group Basics
   * @example
   * style.textContent = `${thingport.selector} .row { display: flex; }`;
   */
  selector: string;
  /**
   * The size of `root` in pixels, kept current as it's resized.
   *
   * @group Basics
   */
  readonly size: SdkSize;
  /**
   * Hears when `root` is resized.
   *
   * @group Basics
   * @param listener Called with the new size.
   * @returns A function that stops it, for the cleanup.
   * @example
   * const stop = thingport.onResize(({ width }) => root.classList.toggle("narrow", width < 400));
   */
  onResize(listener: (size: SdkSize) => void): () => void;
  /**
   * Thingport's colours and font, light or dark. The same values are on `root` as CSS variables, so a stylesheet can
   * use them without the script copying anything across. The script runs again when the user changes theme.
   *
   * @group Basics
   * @example
   * canvas.style.background = thingport.theme.paper;
   */
  theme: SdkTheme;
  /**
   * The language Thingport is in, as a code like `"en"` or `"lt"`, already matched to one it has (`"pt-BR"` gets
   * `"pt"` where that exists, else `"en"`). The script runs again when the user changes language, so this is read
   * once rather than watched.
   *
   * @group Words
   */
  language: string;
  /**
   * Every language Thingport has, English first.
   *
   * @group Words
   */
  languages: SdkLanguage[];
  /**
   * The script's own words, from its `locales/<code>.json` labels, in the user's language. A missing word falls back
   * to English key by key, and a key with no words anywhere comes back as itself, so the gap shows.
   *
   * A number as `count` picks the plural form: the label has a key per form, `<key>.one`, `.two`, `.few`, `.many` and
   * `.other`, and each language gives the ones its own rules use (English `one` and `other`, Russian `one`, `few`,
   * `many` and `other`, the last for fractions such as 1.5), with `.other` standing in for a form it hasn't. Thingport
   * before this returns the key itself: a script that must run on one picks the form there, as `Intl.PluralRules` names
   * it, and asks for `<key>.<form>`, then `<key>.other`.
   *
   * @group Words
   * @param key The label's key.
   * @param vars Values for the `{name}` placeholders in it (text, numbers, `true` or `false`), and `count` to pick a
   * plural form.
   * @returns The sentence.
   * @example
   * t("rings.ring", { n: 2 }); // "Ring 2", or "Žiedas 2" in Lithuanian
   * t("bar.pieces", { count: 21 }); // "pieces", or "деталь" in Russian, where 21 takes the one form
   */
  t(key: string, vars?: Record<string, unknown>): string;
  /**
   * Fills in the script's words in its markup: `data-t` sets an element's text, and `data-t-title`, `data-t-aria`
   * and `data-t-placeholder` fill those attributes. Running it again after adding markup is harmless.
   *
   * @group Words
   * @param where The element to fill in under: `root` when left out.
   * @example
   * // <h2 data-t="wall.title">Wall size</h2>
   * thingport.labels();
   */
  labels(where?: ParentNode): void;
  /**
   * The user's models, as the user. A widget usually only reads.
   *
   * @group Your library
   */
  models: SdkModels;
  /**
   * The user's collections.
   *
   * @group Your library
   */
  collections: SdkCollections;
  /**
   * A request to one of the hosts the metadata's `hosts` lists, made by the Thingport server, so CORS and the local
   * network aren't in the way. Answers as `fetch` does, with the body as text (a binary answer doesn't survive) and
   * `Content-Type` its only header. Any other host throws, as does a cloud metadata address. Redirects aren't
   * followed, the `Cookie` header isn't sent, a string is the only body it carries, and it gives up after 15 seconds
   * and cuts an answer off at 5 MB. The editor's preview of a widget or a tool that hasn't been saved yet can't reach
   * any host.
   *
   * @group Network
   * @param url An `http` or `https` address on a declared host.
   * @param init The method (GET, POST, PUT, PATCH or DELETE), headers and a string body.
   * @example
   * const res = await thingport.fetch("http://octopi.local/api/job", { headers: { "X-Api-Key": key } });
   * const job = await res.json();
   */
  fetch(url: string, init?: RequestInit): Promise<Response>;
  /**
   * Thingport's own REST API, as the user, signed in as the page is.
   *
   * @group Network
   * @param path A path under `/api`, such as `/dashboard/summary`.
   * @param init As `fetch` takes it.
   * @example
   * const summary = await (await thingport.api("/dashboard/summary")).json();
   */
  api(path: string, init?: RequestInit): Promise<Response>;
  /**
   * Hands the user a file to keep, as a browser download.
   *
   * @group Interface
   * @param file Its name and content.
   * @example
   * thingport.download({ name: "label.stl", data: stl });
   */
  download(file: SdkFileInput): void;
  /**
   * Thingport's own toast and confirmation.
   *
   * @group Interface
   */
  ui: SdkUi;
  /**
   * The user's achievements: badges for what they do in Thingport, while an admin has them on.
   *
   * @group Interface
   */
  achievements: SdkAchievements;
  /**
   * A library Thingport carries, for a job a script can't fit inside itself. Fetched the first time anything asks
   * and shared with every widget and tool after that, so ask only when the script needs it: a panel drawn in HTML
   * shouldn't wait on a WebAssembly download.
   *
   * @group Libraries
   * @param name Which library.
   * @example
   * const [{ Manifold }, fonts] = await Promise.all([thingport.library("manifold"), thingport.library("fonts")]);
   */
  library<K extends SdkLibraryName>(name: K): Promise<SdkLibraries[K]>;
  /**
   * The names `library()` takes.
   *
   * @group Libraries
   */
  libraries: SdkLibraryName[];
}

/** What a widget or tool can do with the user's achievements. */
export interface SdkAchievements {
  /**
   * Gives the user a secret badge this widget or tool hides: an easter egg Thingport knows by the script's slug and
   * `key`. Thingport shows them the badge the first time; asked again, nothing happens. Resolves false when there's no
   * such secret for this script, when an admin has achievements off, and in an unsaved draft. Never throws, so an
   * easter egg can't break the script around it; and as Thingport versions before achievements have no
   * `thingport.achievements`, call it as `thingport.achievements?.unlock(key)`.
   *
   * @param key The secret's name, as Thingport's catalogue has it for this script.
   * @returns Whether the user has it now.
   * @example
   * root.addEventListener("dblclick", () => thingport.achievements?.unlock("guest"));
   */
  unlock(key: string): Promise<boolean>;
  /**
   * Requests a secret badge and reports the outcome. Use `thingport.achievements?.unlockWithStatus?.(key)` when
   * supporting hosts with an older SDK.
   *
   * @param key The secret's name, as Thingport's catalogue has it for this script.
   * @returns `"earned"` when the user has it, `"unavailable"` when achievements are off, the secret is unknown, or the
   * script is an unsaved draft, and `"retry"` when the request could not be confirmed. Repeating a claim is safe.
   */
  unlockWithStatus(key: string): Promise<"earned" | "unavailable" | "retry">;
}

/** The `thingport` object a dashboard widget's default export is called with. */
export interface WidgetSdk extends SdkBase {
  /**
   * The size of the panel in pixels and in grid cells, kept current as the user resizes it.
   *
   * @group Basics
   */
  readonly size: WidgetSize;
  /**
   * Hears when the panel is resized.
   *
   * @group Basics
   * @param listener Called with the new size.
   * @returns A function that stops it, for the cleanup.
   * @example
   * const stop = thingport.onResize(({ cols }) => list.classList.toggle("wide", cols >= 6));
   */
  onResize(listener: (size: WidgetSize) => void): () => void;
  /**
   * The panel's settings, as the metadata's `settings` declares them, with their defaults filled in. A toggle is a
   * boolean; text, number and choice settings are strings, numbers included. The widget runs again when they change.
   *
   * @group Basics
   * @example
   * const every = Number(thingport.settings.refresh) * 1000;
   */
  settings: Record<string, any>;
  /**
   * The widget itself. `source` is `"own"` for one the user made, `"community"` for one installed from the
   * repository.
   *
   * @group Basics
   */
  widget: { id: string; slug: string; name: string; version: string; source: "own" | "community" };
  /**
   * The widget's id, as `widget.id`.
   *
   * @group Basics
   */
  widgetId: string;
  /**
   * This panel's id, for a widget that's on the dashboard more than once and keeps something per panel.
   *
   * @group Basics
   */
  instanceId: string;
}

/** The `thingport` object a tool's default export is called with. */
export interface ToolSdk extends SdkBase {
  /**
   * The user's collections, and a dialog asking them for one.
   *
   * @group Your library
   */
  collections: ToolCollections;
  /**
   * Thingport's own toast and confirmation, the collection picker, and closing the window.
   *
   * @group Interface
   */
  ui: ToolUi;
  /**
   * Closes the tool's window.
   *
   * @group Interface
   */
  close(): void;
  /**
   * The tool itself. `id` is null in the editor's preview of a tool not saved yet; `source` is `"repo"` for one
   * installed from the repository and `"own"` for the user's own.
   *
   * @group Tool only
   */
  tool: { id: string | null; slug: string; name: string; version: string; source: "repo" | "own" };
  /**
   * Who's using the tool: the signed-in user, as the others see them, so a tool can say "you" with their own name and
   * picture before they've shared anything. Null only where nobody is signed in.
   *
   * @group Tool only
   */
  user: SdkPerson | null;
  /**
   * What the tool was opened on, empty when it's opened from the Tools page. When one of its `commands` was picked on a
   * model's page, `command` is that command's id and `modelId` the model; a command `on: "file"` also gets `fileId`,
   * the file picked there, one of the model's `files`. A command `on: "selection"` gets `modelIds`, the selected
   * models in grid order when the action was picked. A command with `window: false` gets its context in `run`.
   * A part of a model's page (`modelPage` in the metadata) gets `modelId`, `fileId`, the file picked on the page, and
   * `place`: `"info"`, `"tab"` or `"image"`. The part is drawn again when another file is picked.
   *
   * @group Tool only
   * @example
   * const { command, modelId, fileId } = thingport.context;
   * if (command === "estimate") measure(await thingport.models.file(modelId, fileId));
   */
  context: {
    modelId?: string;
    modelIds?: readonly string[];
    fileId?: string;
    command?: string;
    place?: "info" | "tab" | "image";
  };
  /**
   * The static preview available to a model page's `modelImage` contribution when an overlay can be drawn.
   * Draw on `root` to place elements over the preview. Use `key` to identify the gallery image or rendered plate
   * on this model, and pass it to `shared.list` to match the preview on other copies.
   *
   * @group Tool only
   * @example
   * const { preview } = thingport;
   * if (preview) {
   *   preview.root.dataset.preview = preview.key;
   * }
   */
  preview?: { key: string; root: HTMLElement };
  /**
   * JSON kept for this user and this tool, so the window opens where they left it. In the editor's preview of a tool
   * not saved yet, it lasts only as long as the preview.
   *
   * @group Tool only
   */
  storage: SdkStorage;
  /**
   * JSON the tool's users share with each other, each entry its writer's own, and the part of a model's page that
   * shows the ones about it. In the editor's preview of a tool not saved yet, it reads nothing and keeps nothing.
   *
   * @group Tool only
   */
  shared: SdkShared;
  /**
   * Whether the instance's social features are on (`enabled`), and chats with them (`chats`): what lets users see
   * each other's models, so a tool can offer what depends on that only while it works. It's the status as last known, at
   * most about a minute old, so a change an admin makes elsewhere reaches the tool within that minute.
   *
   * @group Tool only
   * @example
   * const { enabled } = await thingport.social();
   */
  social(): Promise<{ enabled: boolean; chats: boolean }>;
  /**
   * The models a tool from the repository brings, by the keys its metadata gives them. An admin may install a tool
   * without them, which is usual where they're large, so `printId` is null for one that isn't here yet. A user's own
   * tool brings none.
   *
   * @group Tool only
   * @example
   * const joint = (await thingport.toolModels()).find((model) => model.key === "joint");
   */
  toolModels(): Promise<SdkToolModel[]>;
  /**
   * Fetches the tool's models that aren't here yet and gives the user their copies. Ask for the few a piece of work
   * needs, and only once the user has agreed to wait for them.
   *
   * @group Tool only
   * @param keys The models' keys.
   * @returns What came, and why the rest didn't, in the provider's own words.
   * @example
   * const { failed } = await thingport.fetchToolModels(["tile-8x8"]);
   * if (failed.length) thingport.ui.toast(failed[0].reason, "warning");
   */
  fetchToolModels(keys: string[]): Promise<SdkToolModelsFetched>;
}
