# SDK reference

Everything the `thingport` object has: what a widget's or a tool's default export is called with. Most of it is the
same for both; the **At a glance** table says which has what, and a member that differs shows each form. How a script
runs, and what it may reach, is in the [overview](overview.md).

> [!NOTE]
> This reference is generated from the SDK's own types, [`frontend/src/sdk/types.ts`](../../frontend/src/sdk/types.ts),
> by `npm run sdk:sync`, and CI fails when it's out of date. The guides an AI assistant reads over MCP are generated
> from the same file.

Signatures are written in TypeScript; scripts are plain JavaScript. For an editor that completes `thingport.` and
checks your calls, put [`thingport.d.ts`](examples/thingport.d.ts) beside the script and start it with:

```js
// @ts-check

/** @param {import("./thingport").WidgetSdk} thingport */
export default function mount(thingport) {}
```

For a tool, the type is `ToolSdk`.

<!-- sdk:reference -->
<!-- Written by scripts/sync-sdk-docs.mjs from frontend/src/sdk/types.ts: change it there. -->

## At a glance

| Member                                    | Widget | Tool | What it is                                                                                                                                                                                       |
| ----------------------------------------- | :----: | :--: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`root`](#root)                           |   ✓    |  ✓   | The element to draw into: the panel or the window, with the HTML already in it.                                                                                                                  |
| [`selector`](#selector)                   |   ✓    |  ✓   | A CSS selector for `root`, unique on the page, to scope styles to it.                                                                                                                            |
| [`size`](#size)                           |   ✓    |  ✓   | The size of `root` in pixels, kept current as it's resized.                                                                                                                                      |
| [`onResize`](#onresizelistener)           |   ✓    |  ✓   | Hears when `root` is resized.                                                                                                                                                                    |
| [`theme`](#theme)                         |   ✓    |  ✓   | Thingport's colours and font, light or dark.                                                                                                                                                     |
| [`settings`](#settings)                   |   ✓    |      | The panel's settings, as the metadata's `settings` declares them, with their defaults filled in.                                                                                                 |
| [`widget`](#widget)                       |   ✓    |      | The widget itself.                                                                                                                                                                               |
| [`widgetId`](#widgetid)                   |   ✓    |      | The widget's id, as `widget.id`.                                                                                                                                                                 |
| [`instanceId`](#instanceid)               |   ✓    |      | This panel's id, for a widget that's on the dashboard more than once and keeps something per panel.                                                                                              |
| [`language`](#language)                   |   ✓    |  ✓   | The language Thingport is in, as a code like `"en"` or `"lt"`, already matched to one it has (`"pt-BR"` gets `"pt"` where that exists, else `"en"`).                                             |
| [`languages`](#languages)                 |   ✓    |  ✓   | Every language Thingport has, English first.                                                                                                                                                     |
| [`t`](#tkey-vars)                         |   ✓    |  ✓   | The script's own words, from its `locales/<code>.json` labels, in the user's language.                                                                                                           |
| [`labels`](#labelswhere)                  |   ✓    |  ✓   | Fills in the script's words in its markup: `data-t` sets an element's text, and `data-t-title`, `data-t-aria` and `data-t-placeholder` fill those attributes.                                    |
| [`models`](#models)                       |   ✓    |  ✓   | The user's models, as the user.                                                                                                                                                                  |
| [`collections`](#collections)             |   ✓    |  ✓   | The user's collections.                                                                                                                                                                          |
| [`fetch`](#fetchurl-init)                 |   ✓    |  ✓   | A request to one of the hosts the metadata's `hosts` lists, made by the Thingport server, so CORS and the local network aren't in the way.                                                       |
| [`api`](#apipath-init)                    |   ✓    |  ✓   | Thingport's own REST API, as the user, signed in as the page is.                                                                                                                                 |
| [`download`](#downloadfile)               |   ✓    |  ✓   | Hands the user a file to keep, as a browser download.                                                                                                                                            |
| [`ui`](#ui)                               |   ✓    |  ✓   | Thingport's own toast and confirmation.                                                                                                                                                          |
| [`achievements`](#achievements)           |   ✓    |  ✓   | The user's achievements: badges for what they do in Thingport, while an admin has them on.                                                                                                       |
| [`close`](#close)                         |        |  ✓   | Closes the tool's window.                                                                                                                                                                        |
| [`library`](#libraryname)                 |   ✓    |  ✓   | A library Thingport carries, for a job a script can't fit inside itself.                                                                                                                         |
| [`libraries`](#libraries)                 |   ✓    |  ✓   | The names `library()` takes.                                                                                                                                                                     |
| [`tool`](#tool)                           |        |  ✓   | The tool itself.                                                                                                                                                                                 |
| [`user`](#user)                           |        |  ✓   | Who's using the tool: the signed-in user, as the others see them, so a tool can say "you" with their own name and picture before they've shared anything.                                        |
| [`context`](#context)                     |        |  ✓   | What the tool was opened on, empty when it's opened from the Tools page.                                                                                                                         |
| [`preview`](#preview)                     |        |  ✓   | The static preview available to a model page's `modelImage` contribution when an overlay can be drawn.                                                                                           |
| [`storage`](#storage)                     |        |  ✓   | JSON kept for this user and this tool, so the window opens where they left it.                                                                                                                   |
| [`shared`](#shared)                       |        |  ✓   | JSON the tool's users share with each other, each entry its writer's own, and the part of a model's page that shows the ones about it.                                                           |
| [`social`](#social)                       |        |  ✓   | Whether the instance's social features are on (`enabled`), and chats with them (`chats`): what lets users see each other's models, so a tool can offer what depends on that only while it works. |
| [`toolModels`](#toolmodels)               |        |  ✓   | The models a tool from the repository brings, by the keys its metadata gives them.                                                                                                               |
| [`fetchToolModels`](#fetchtoolmodelskeys) |        |  ✓   | Fetches the tool's models that aren't here yet and gives the user their copies.                                                                                                                  |

## Basics

### `root`

_Widgets and tools_

```ts
thingport.root: HTMLElement
```

The element to draw into: the panel or the window, with the HTML already in it. The theme is on it as CSS variables (see `theme`). Draw only inside it; it's emptied when the script stops.

```js
thingport.root.querySelector("h2").textContent = "Hello";
```

### `selector`

_Widgets and tools_

```ts
thingport.selector: string
```

A CSS selector for `root`, unique on the page, to scope styles to it.

```js
style.textContent = `${thingport.selector} .row { display: flex; }`;
```

### `size`

**In a widget:**

```ts
thingport.size: WidgetSize
```

The size of the panel in pixels and in grid cells, kept current as the user resizes it.

See [`WidgetSize`](#widgetsize).

**In a tool:**

```ts
thingport.size: SdkSize
```

The size of `root` in pixels, kept current as it's resized.

See [`SdkSize`](#sdksize).

### `onResize(listener)`

**In a widget:**

```ts
thingport.onResize(listener: (size: WidgetSize) => void): () => void
```

Hears when the panel is resized.

| Parameter  | What it is                |
| ---------- | ------------------------- |
| `listener` | Called with the new size. |

**Returns:** A function that stops it, for the cleanup.

See [`WidgetSize`](#widgetsize).

```js
const stop = thingport.onResize(({ cols }) => list.classList.toggle("wide", cols >= 6));
```

**In a tool:**

```ts
thingport.onResize(listener: (size: SdkSize) => void): () => void
```

Hears when `root` is resized.

| Parameter  | What it is                |
| ---------- | ------------------------- |
| `listener` | Called with the new size. |

**Returns:** A function that stops it, for the cleanup.

See [`SdkSize`](#sdksize).

```js
const stop = thingport.onResize(({ width }) => root.classList.toggle("narrow", width < 400));
```

### `theme`

_Widgets and tools_

```ts
thingport.theme: SdkTheme
```

Thingport's colours and font, light or dark. The same values are on `root` as CSS variables, so a stylesheet can use them without the script copying anything across. The script runs again when the user changes theme.

See [`SdkTheme`](#sdktheme).

```js
canvas.style.background = thingport.theme.paper;
```

### `settings`

_Widgets only_

```ts
thingport.settings: Record<string, any>
```

The panel's settings, as the metadata's `settings` declares them, with their defaults filled in. A toggle is a boolean; text, number and choice settings are strings, numbers included. The widget runs again when they change.

```js
const every = Number(thingport.settings.refresh) * 1000;
```

### `widget`

_Widgets only_

```ts
thingport.widget: { id: string; slug: string; name: string; version: string; source: "own" | "community" }
```

The widget itself. `source` is `"own"` for one the user made, `"community"` for one installed from the repository.

### `widgetId`

_Widgets only_

```ts
thingport.widgetId: string
```

The widget's id, as `widget.id`.

### `instanceId`

_Widgets only_

```ts
thingport.instanceId: string
```

This panel's id, for a widget that's on the dashboard more than once and keeps something per panel.

## Words

### `language`

_Widgets and tools_

```ts
thingport.language: string
```

The language Thingport is in, as a code like `"en"` or `"lt"`, already matched to one it has (`"pt-BR"` gets `"pt"` where that exists, else `"en"`). The script runs again when the user changes language, so this is read once rather than watched.

### `languages`

_Widgets and tools_

```ts
thingport.languages: SdkLanguage[]
```

Every language Thingport has, English first.

See [`SdkLanguage`](#sdklanguage).

### `t(key, vars?)`

_Widgets and tools_

```ts
thingport.t(key: string, vars?: Record<string, unknown>): string
```

The script's own words, from its `locales/<code>.json` labels, in the user's language. A missing word falls back to English key by key, and a key with no words anywhere comes back as itself, so the gap shows.

A number as `count` picks the plural form: the label has a key per form, `<key>.one`, `.two`, `.few`, `.many` and `.other`, and each language gives the ones its own rules use (English `one` and `other`, Russian `one`, `few`, `many` and `other`, the last for fractions such as 1.5), with `.other` standing in for a form it hasn't. Thingport before this returns the key itself: a script that must run on one picks the form there, as `Intl.PluralRules` names it, and asks for `<key>.<form>`, then `<key>.other`.

| Parameter | What it is                                                                                                        |
| --------- | ----------------------------------------------------------------------------------------------------------------- |
| `key`     | The label's key.                                                                                                  |
| `vars`    | Values for the `{name}` placeholders in it (text, numbers, `true` or `false`), and `count` to pick a plural form. |

**Returns:** The sentence.

```js
t("rings.ring", { n: 2 }); // "Ring 2", or "Žiedas 2" in Lithuanian
t("bar.pieces", { count: 21 }); // "pieces", or "деталь" in Russian, where 21 takes the one form
```

### `labels(where?)`

_Widgets and tools_

```ts
thingport.labels(where?: ParentNode): void
```

Fills in the script's words in its markup: `data-t` sets an element's text, and `data-t-title`, `data-t-aria` and `data-t-placeholder` fill those attributes. Running it again after adding markup is harmless.

| Parameter | What it is                                          |
| --------- | --------------------------------------------------- |
| `where`   | The element to fill in under: `root` when left out. |

```js
// <h2 data-t="wall.title">Wall size</h2>
thingport.labels();
```

## Your library

### `models`

_Widgets and tools_

```ts
thingport.models: SdkModels
```

The user's models, as the user. A widget usually only reads.

#### `models.list(options?)`

```ts
thingport.models.list(options?: SdkModelQuery): Promise<SdkModelPage>
```

A page of the library's models, newest first.

| Parameter | What it is                            |
| --------- | ------------------------------------- |
| `options` | What to narrow it to, and which page. |

See [`SdkModelQuery`](#sdkmodelquery), [`SdkModelPage`](#sdkmodelpage).

```js
const { models, hasMore } = await thingport.models.list({ tags: ["gridfinity"], limit: 20 });
```

#### `models.search(q)`

```ts
thingport.models.search(q: string): Promise<SdkSearchResult>
```

The best matches for a search, as the search box finds them: models, collections and tags.

| Parameter | What it is             |
| --------- | ---------------------- |
| `q`       | The words to look for. |

See [`SdkSearchResult`](#sdksearchresult).

```js
const { models, tags } = await thingport.models.search("benchy");
```

#### `models.get(id)`

```ts
thingport.models.get(id: string): Promise<SdkModel>
```

One model.

| Parameter | What it is      |
| --------- | --------------- |
| `id`      | The model's id. |

See [`SdkModel`](#sdkmodel).

```js
const model = await thingport.models.get(id);
```

#### `models.file(id, fileId?)`

```ts
thingport.models.file(id: string, fileId?: string): Promise<ArrayBuffer>
```

One of a model's 3D files.

| Parameter | What it is                                   |
| --------- | -------------------------------------------- |
| `id`      | The model's id.                              |
| `fileId`  | One of its `files`; the first when left out. |

**Returns:** The file's bytes. Throws when the model has no such file, or when the file is missing from storage.

```js
const stl = await thingport.models.file(model.id);
```

#### `models.relatedFiles(id)`

```ts
thingport.models.relatedFiles(id: string): Promise<SdkRelatedFile[]>
```

The files kept beside a model that aren't plates: the script it was generated from, a readme, a diagram.

| Parameter | What it is      |
| --------- | --------------- |
| `id`      | The model's id. |

See [`SdkRelatedFile`](#sdkrelatedfile).

```js
const scad = (await thingport.models.relatedFiles(id)).find((file) => file.name.endsWith(".scad"));
```

#### `models.relatedText(id, fileId)`

```ts
thingport.models.relatedText(id: string, fileId: string): Promise<string>
```

One of those files, as text.

| Parameter | What it is                 |
| --------- | -------------------------- |
| `id`      | The model's id.            |
| `fileId`  | One of its `relatedFiles`. |

```js
const source = await thingport.models.relatedText(id, scad.id);
```

#### `models.create(input)`

```ts
thingport.models.create(input: SdkNewModel): Promise<SdkModel>
```

Makes a model of the files given, in a collection when one is given. Each goes where its kind says: model files are its plates (with none, its laser and sliced files), a picture goes in its gallery and the rest are kept beside them. With no plate, a script or CAD file makes a model with no plates; files none of which can make a model on their own, such as only PDFs or pictures, are refused, named.

| Parameter | What it is                                         |
| --------- | -------------------------------------------------- |
| `input`   | Its name, description, tags, collection and files. |

**Returns:** The new model.

See [`SdkNewModel`](#sdknewmodel), [`SdkModel`](#sdkmodel).

```js
const model = await thingport.models.create({
  name: "Cube 20 mm",
  tags: ["generated"],
  files: [{ name: "cube-20.stl", data: stl }],
});
```

#### `models.addFiles(id, files)`

```ts
thingport.models.addFiles(id: string, files: SdkFileInput[]): Promise<SdkModel>
```

Adds files to a model, each where its kind says: a model, laser or sliced file becomes a plate, a picture (PNG, JPEG, WebP) up to 8 MB goes to its gallery, and anything else is kept beside its plates as a related file. Junk such as `.DS_Store` is left out, and so is a file that can't go in while others do (a picture the gallery can't read, a glTF scene missing a file it names): the model returned shows what went in.

| Parameter | What it is        |
| --------- | ----------------- |
| `id`      | The model's id.   |
| `files`   | The files to add. |

**Returns:** The model as it is now.

See [`SdkFileInput`](#sdkfileinput), [`SdkModel`](#sdkmodel).

#### `models.addRelatedFiles(id, files)`

```ts
thingport.models.addRelatedFiles(id: string, files: SdkFileInput[]): Promise<{ model: SdkModel; failed: { index: number; name: string; error: string; maybeSaved?: true }[] }>
```

Adds files to a model as related files, kept beside its plates: a README, a guide, a script, a G-code. A name another of its files has gets a number, and none of them becomes a plate or the model's prepared print. Each file goes in on its own: one that can't be saved is in `failed`, by its place in `files` (`index`, as two files may share a name), and the others are added all the same, so send only those again. One with `maybeSaved` failed in a way that doesn't say it wasn't saved (the server erred or timed out, or an earlier try of it is still being saved): wait for that try to settle, as a file still being saved isn't among the model's files yet, then look for it there before sending it again, as one sent again is saved beside it under a numbered name. When none of them can be added, it throws instead: the error of one whose outcome is unknown (so it may be saved), else the first one's. A network error, or an answer that couldn't be read, is thrown as it is, with no answer for each file: any of them may have been saved, or still be being saved, so wait for that to settle as above before looking for them among the model's files, and only then send one again. It also throws when the files went in but the model couldn't be read after them, naming the files added, so they aren't sent again: that error carries `added` (`{ index, name }` of each) and `failed`, as it'd have been returned.

| Parameter | What it is        |
| --------- | ----------------- |
| `id`      | The model's id.   |
| `files`   | The files to add. |

**Returns:** The model as it is now, and the files that couldn't be added with why.

See [`SdkFileInput`](#sdkfileinput), [`SdkModel`](#sdkmodel).

```js
const { model, failed } = await thingport.models.addRelatedFiles(id, [{ name: "settings.txt", data: "0.2 mm" }]);
if (failed.length) console.warn(failed.map((file) => `${file.name}: ${file.error}`).join("\n"));
```

#### `models.addImages(id, images)`

```ts
thingport.models.addImages(id: string, images: SdkFileInput[]): Promise<SdkModel>
```

Adds pictures (PNG, JPEG, WebP) to a model's gallery. The first becomes its cover in place of the render.

| Parameter | What it is      |
| --------- | --------------- |
| `id`      | The model's id. |
| `images`  | The pictures.   |

**Returns:** The model as it is now.

See [`SdkFileInput`](#sdkfileinput), [`SdkModel`](#sdkmodel).

```js
const png = await new Promise((done) => canvas.toBlob(done));
await thingport.models.addImages(model.id, [{ name: "cover.png", data: png }]);
```

#### `models.replaceFile(id, fileId, file)`

```ts
thingport.models.replaceFile(id: string, fileId: string, file: SdkFileInput): Promise<SdkModel>
```

Replaces one of a model's plates with a new model, laser or sliced file, in the same place in its order. Any other file throws before anything is saved, as it can't be a plate; add it with `addRelatedFiles`.

| Parameter | What it is                               |
| --------- | ---------------------------------------- |
| `id`      | The model's id.                          |
| `fileId`  | The file to replace, one of its `files`. |
| `file`    | The new file.                            |

**Returns:** The model as it is now.

See [`SdkFileInput`](#sdkfileinput), [`SdkModel`](#sdkmodel).

#### `models.update(id, patch)`

```ts
thingport.models.update(id: string, patch: { name?: string; description?: string; tags?: string[] }): Promise<SdkModel>
```

Changes a model's name, description or tags. Only what's given changes; `tags` replaces the list.

| Parameter | What it is      |
| --------- | --------------- |
| `id`      | The model's id. |
| `patch`   | What to change. |

**Returns:** The model as it is now.

See [`SdkModel`](#sdkmodel).

```js
await thingport.models.update(model.id, { tags: [...model.tags, "printed"] });
```

#### `models.open(id)`

```ts
thingport.models.open(id: string): void
```

Leaves for the model's page. A tool's window closes first.

| Parameter | What it is      |
| --------- | --------------- |
| `id`      | The model's id. |

### `collections`

**In a widget:**

```ts
thingport.collections: SdkCollections
```

The user's collections.

**In a tool:**

```ts
thingport.collections: ToolCollections
```

The user's collections, and a dialog asking them for one.

#### `collections.list()`

```ts
thingport.collections.list(): Promise<SdkCollection[]>
```

The user's collections, without the built-in Favourites and Browsing History.

See [`SdkCollection`](#sdkcollection).

```js
const collections = await thingport.collections.list();
```

#### `collections.get(id)`

```ts
thingport.collections.get(id: string): Promise<SdkCollection>
```

One collection.

| Parameter | What it is           |
| --------- | -------------------- |
| `id`      | The collection's id. |

See [`SdkCollection`](#sdkcollection).

#### `collections.create(input)`

```ts
thingport.collections.create(input: SdkNewCollection): Promise<SdkCollection>
```

Makes a collection.

| Parameter | What it is                      |
| --------- | ------------------------------- |
| `input`   | Its name, description and tags. |

**Returns:** The new collection.

See [`SdkNewCollection`](#sdknewcollection), [`SdkCollection`](#sdkcollection).

```js
const shelf = await thingport.collections.create({ name: "Labels" });
```

#### `collections.models(id, options?)`

```ts
thingport.collections.models(id: string, options?: SdkPage): Promise<SdkModelPage>
```

A page of the models in a collection, newest first.

| Parameter | What it is           |
| --------- | -------------------- |
| `id`      | The collection's id. |
| `options` | Which page.          |

See [`SdkPage`](#sdkpage), [`SdkModelPage`](#sdkmodelpage).

```js
const { models } = await thingport.collections.models(id, { limit: 10 });
```

#### `collections.add(id, modelIds)`

```ts
thingport.collections.add(id: string, modelIds: string[]): Promise<void>
```

Puts models from the library into a collection.

| Parameter  | What it is            |
| ---------- | --------------------- |
| `id`       | The collection's id.  |
| `modelIds` | The models to put in. |

#### `collections.remove(id, modelIds)`

```ts
thingport.collections.remove(id: string, modelIds: string[]): Promise<void>
```

Takes models out of a collection. They stay in the library.

| Parameter  | What it is              |
| ---------- | ----------------------- |
| `id`       | The collection's id.    |
| `modelIds` | The models to take out. |

#### `collections.pick(options?)`

_Tools only_

```ts
thingport.collections.pick(options?: { title?: string }): Promise<SdkCollection | null>
```

Asks the user which collection, or for a new one, as a Save dialog would. A dashboard has no such dialog, so a widget saves into a collection its settings name instead.

| Parameter | What it is                     |
| --------- | ------------------------------ |
| `options` | `title`: what the dialog asks. |

**Returns:** The collection, or `null` when the user cancels.

See [`SdkCollection`](#sdkcollection).

```js
const collection = await thingport.collections.pick({ title: t("save.where") });
if (!collection) return;
```

## Network

### `fetch(url, init?)`

_Widgets and tools_

```ts
thingport.fetch(url: string, init?: RequestInit): Promise<Response>
```

A request to one of the hosts the metadata's `hosts` lists, made by the Thingport server, so CORS and the local network aren't in the way. Answers as `fetch` does, with the body as text (a binary answer doesn't survive) and `Content-Type` its only header. Any other host throws, as does a cloud metadata address. Redirects aren't followed, the `Cookie` header isn't sent, a string is the only body it carries, and it gives up after 15 seconds and cuts an answer off at 5 MB. The editor's preview of a widget or a tool that hasn't been saved yet can't reach any host.

| Parameter | What it is                                                               |
| --------- | ------------------------------------------------------------------------ |
| `url`     | An `http` or `https` address on a declared host.                         |
| `init`    | The method (GET, POST, PUT, PATCH or DELETE), headers and a string body. |

```js
const res = await thingport.fetch("http://octopi.local/api/job", { headers: { "X-Api-Key": key } });
const job = await res.json();
```

### `api(path, init?)`

_Widgets and tools_

```ts
thingport.api(path: string, init?: RequestInit): Promise<Response>
```

Thingport's own REST API, as the user, signed in as the page is.

| Parameter | What it is                                         |
| --------- | -------------------------------------------------- |
| `path`    | A path under `/api`, such as `/dashboard/summary`. |
| `init`    | As `fetch` takes it.                               |

```js
const summary = await (await thingport.api("/dashboard/summary")).json();
```

## Interface

### `download(file)`

_Widgets and tools_

```ts
thingport.download(file: SdkFileInput): void
```

Hands the user a file to keep, as a browser download.

| Parameter | What it is            |
| --------- | --------------------- |
| `file`    | Its name and content. |

See [`SdkFileInput`](#sdkfileinput).

```js
thingport.download({ name: "label.stl", data: stl });
```

### `ui`

**In a widget:**

```ts
thingport.ui: SdkUi
```

Thingport's own toast and confirmation.

**In a tool:**

```ts
thingport.ui: ToolUi
```

Thingport's own toast and confirmation, the collection picker, and closing the window.

#### `ui.toast(message, severity?, options?)`

```ts
thingport.ui.toast(message: string, severity?: SdkSeverity, options?: SdkToastOptions): void
```

Shows a short message in Thingport's own toast.

| Parameter  | What it is                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `message`  | What to say.                                                                                                                                                                    |
| `severity` | How it looks: `"info"` when left out.                                                                                                                                           |
| `options`  | `openModel`: a model's id, for an Open button on the toast that leaves for its page. A tool can instead supply `openWindow` with the label for a button opening its own window. |

See [`SdkSeverity`](#sdkseverity), [`SdkToastOptions`](#sdktoastoptions).

```js
const model = await thingport.models.create({ name, files });
thingport.ui.toast(t("save.done", { name: model.name }), "success", { openModel: model.id });
```

#### `ui.confirm(options)`

```ts
thingport.ui.confirm(options: SdkConfirmOptions): Promise<boolean>
```

Asks the user to confirm, in Thingport's own dialog.

| Parameter | What it is            |
| --------- | --------------------- |
| `options` | What to ask, and how. |

**Returns:** Whether they confirmed.

See [`SdkConfirmOptions`](#sdkconfirmoptions).

```js
if (!(await thingport.ui.confirm({ message: t("clear.ask"), destructive: true }))) return;
```

#### `ui.openModel(id)`

```ts
thingport.ui.openModel(id: string): void
```

Leaves for a model's page, as `models.open` does. A tool's window closes first.

| Parameter | What it is      |
| --------- | --------------- |
| `id`      | The model's id. |

#### `ui.pickCollection(options?)`

_Tools only_

```ts
thingport.ui.pickCollection(options?: { title?: string }): Promise<SdkCollection | null>
```

The same dialog as `collections.pick`.

| Parameter | What it is                     |
| --------- | ------------------------------ |
| `options` | `title`: what the dialog asks. |

**Returns:** The collection, or `null` when the user cancels.

See [`SdkCollection`](#sdkcollection).

#### `ui.pickModels(options?)`

_Tools only_

```ts
thingport.ui.pickModels(options?: { title?: string; confirmLabel?: string; max?: number }): Promise<SdkModel[]>
```

Thingport's model picker: the user's own models, newest first, found as they type.

| Parameter | What it is                                                                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `options` | `title`: what the dialog asks. `confirmLabel`: its button, which shows the count after it. `max`: how many can be picked, 1 to 100, 20 when left out; with 1, a click picks straight away. |

**Returns:** The picked models in the order they were picked, or an empty array when the user cancels.

See [`SdkModel`](#sdkmodel).

```js
const picked = await thingport.ui.pickModels({ title: t("add.title"), confirmLabel: t("add.confirm") });
```

#### `ui.close()`

_Tools only_

```ts
thingport.ui.close(): void
```

Closes the tool's window, as `close()` does. In a part of a model's page it does nothing.

#### `ui.popover(anchor, draw, options?)`

_Tools only_

```ts
thingport.ui.popover(anchor: Element, draw: (root: HTMLElement) => void | (() => void), options?: { placement?: "bottom" | "top" | "left" | "right"; width?: number }): { close(): void }
```

Opens Thingport's popover beside an element of the tool's, with an empty element for the tool to draw into, the theme on it as CSS variables. It closes on a click outside it, on Escape, or with `close()`, and `draw`'s returned function runs then.

| Parameter | What it is                                                                                            |
| --------- | ----------------------------------------------------------------------------------------------------- |
| `anchor`  | The element it opens beside, such as the button that opened it.                                       |
| `draw`    | Draws the popover's content into `root`; may return a cleanup.                                        |
| `options` | `placement`: which side of `anchor`, `"bottom"` when left out. `width`: in pixels, 320 when left out. |

**Returns:** Closes it.

```js
button.onclick = () =>
  thingport.ui.popover(button, (root) => {
    root.textContent = "Hi";
  });
```

#### `ui.showTab()`

_Tools only_

```ts
thingport.ui.showTab(): void
```

On a model's page, shows the tool's tab in the description box and scrolls to it. Does nothing where the tool has no tab, or off a model's page.

#### `ui.selectFile(fileId)`

_Tools only_

```ts
thingport.ui.selectFile(fileId: string): void
```

On a model's page, picks one of the model's files, as picking it in the side panel does, so every part follows it.

| Parameter | What it is                  |
| --------- | --------------------------- |
| `fileId`  | One of the model's `files`. |

#### `ui.openWindow()`

_Tools only_

```ts
thingport.ui.openWindow(): void
```

Opens the tool's own window, on the model when there is one.

#### `ui.prompt(options)`

_Tools only_

```ts
thingport.ui.prompt(options: SdkPromptOptions): Promise<string | null>
```

Asks for a line or a few of text in Thingport's own dialog, such as a note to go with something.

| Parameter | What it is            |
| --------- | --------------------- |
| `options` | What to ask, and how. |

**Returns:** The text, trimmed (`""` from `skipLabel`'s button or an empty box), or `null` when the user closes it.

See [`SdkPromptOptions`](#sdkpromptoptions).

```js
const note = await thingport.ui.prompt({
  title: t("add.title"),
  model: modelId,
  confirmLabel: t("add.confirm"),
  skipLabel: t("add.skip"),
});
if (note === null) return;
```

### `achievements`

_Widgets and tools_

```ts
thingport.achievements: SdkAchievements
```

The user's achievements: badges for what they do in Thingport, while an admin has them on.

#### `achievements.unlock(key)`

```ts
thingport.achievements.unlock(key: string): Promise<boolean>
```

Gives the user a secret badge this widget or tool hides: an easter egg Thingport knows by the script's slug and `key`. Thingport shows them the badge the first time; asked again, nothing happens. Resolves false when there's no such secret for this script, when an admin has achievements off, and in an unsaved draft. Never throws, so an easter egg can't break the script around it; and as Thingport versions before achievements have no `thingport.achievements`, call it as `thingport.achievements?.unlock(key)`.

| Parameter | What it is                                                          |
| --------- | ------------------------------------------------------------------- |
| `key`     | The secret's name, as Thingport's catalogue has it for this script. |

**Returns:** Whether the user has it now.

```js
root.addEventListener("dblclick", () => thingport.achievements?.unlock("guest"));
```

#### `achievements.unlockWithStatus(key)`

```ts
thingport.achievements.unlockWithStatus(key: string): Promise<"earned" | "unavailable" | "retry">
```

Requests a secret badge and reports the outcome. Use `thingport.achievements?.unlockWithStatus?.(key)` when supporting hosts with an older SDK.

| Parameter | What it is                                                          |
| --------- | ------------------------------------------------------------------- |
| `key`     | The secret's name, as Thingport's catalogue has it for this script. |

**Returns:** `"earned"` when the user has it, `"unavailable"` when achievements are off, the secret is unknown, or the script is an unsaved draft, and `"retry"` when the request could not be confirmed. Repeating a claim is safe.

### `close()`

_Tools only_

```ts
thingport.close(): void
```

Closes the tool's window.

## Libraries

### `library(name)`

_Widgets and tools_

```ts
thingport.library<K extends SdkLibraryName>(name: K): Promise<SdkLibraries[K]>
```

A library Thingport carries, for a job a script can't fit inside itself. Fetched the first time anything asks and shared with every widget and tool after that, so ask only when the script needs it: a panel drawn in HTML shouldn't wait on a WebAssembly download.

| Parameter | What it is     |
| --------- | -------------- |
| `name`    | Which library. |

See [`SdkLibraryName`](#sdklibraryname).

```js
const [{ Manifold }, fonts] = await Promise.all([thingport.library("manifold"), thingport.library("fonts")]);
```

#### `library("three")`

[Three.js](https://threejs.org/docs/), the copy Thingport draws models with, plus `mergeGeometries` and `mergeVertices` from its `BufferGeometryUtils`.

```js
const THREE = await thingport.library("three");
const box = new THREE.BoxGeometry(20, 20, 20);
```

#### `library("opentype")`

[opentype.js](https://opentype.js.org/): reads a TTF or OTF and gives a glyph's real outline, counters and all.

```js
const opentype = await thingport.library("opentype");
const font = opentype.parse(await file.arrayBuffer());
```

#### `library("manifold")`

[Manifold](https://manifoldcad.org/docs/jsapi/), started and ready: solid modelling whose results stay watertight, with the 2D cross-sections and offsetting that go with it.

```js
const { Manifold } = await thingport.library("manifold");
const ring = Manifold.cylinder(4, 20, 20, 64).subtract(Manifold.cylinder(4, 16, 16, 64));
const mesh = ring.getMesh();
```

#### `library("fonts")`

The typefaces Thingport carries, under the Open Font License. They are all static faces: a variable font's outlines are only right once its deltas are applied, which opentype.js doesn't do.

##### `fonts.list`

```ts
fonts.list: readonly SdkFont[]
```

Every typeface, in the order a picker should show them.

See [`SdkFont`](#sdkfont).

```js
const fonts = await thingport.library("fonts");
select.append(...fonts.list.map((font) => new Option(font.name, font.id)));
```

##### `fonts.bytes(id)`

```ts
fonts.bytes(id: string): Promise<ArrayBuffer>
```

The font file itself.

| Parameter | What it is           |
| --------- | -------------------- |
| `id`      | One of `list`'s ids. |

**Returns:** The TTF's bytes.

```js
const ttf = await fonts.bytes("pt-sans");
```

##### `fonts.load(id)`

```ts
fonts.load(id: string): Promise<ExternalLibrary>
```

The font parsed by opentype.js, the same `Font` every widget and tool asking for it gets.

| Parameter | What it is           |
| --------- | -------------------- |
| `id`      | One of `list`'s ids. |

**Returns:** An opentype.js `Font`.

See [`ExternalLibrary`](#externallibrary).

```js
const font = await fonts.load("bebas-neue");
const path = font.getPath("HELLO", 0, 0, 72);
```

#### `library("openscad")`

OpenSCAD itself, built for the browser, for the models that came with the script they were generated from. A render runs in a worker, so the page keeps drawing, and nothing leaves the browser: the script, the parameters and the result stay in the tab until something saves them. A script may `include` the libraries in `libraries`.

##### `openscad.parameters(source)`

```ts
openscad.parameters(source: string): Promise<ScadParameters>
```

What parameters a script offers, read by OpenSCAD itself, so it's the list the script's author saw. That includes the ones a script declares below its first `{`, which OpenSCAD alone wouldn't read but a site's customizer may.

| Parameter | What it is         |
| --------- | ------------------ |
| `source`  | The script's text. |

See [`ScadParameters`](#scadparameters).

```js
const openscad = await thingport.library("openscad");
const { parameters } = await openscad.parameters(source);
```

##### `openscad.render(source, options?)`

```ts
openscad.render(source: string, options?: ScadRenderOptions): Promise<ScadRender>
```

The model a script makes of a given set of parameters.

| Parameter | What it is                                            |
| --------- | ----------------------------------------------------- |
| `source`  | The script's text.                                    |
| `options` | The parameters, the format and a signal to cancel it. |

**Returns:** The file, the engine's log and the time it took. A 3MF unless `format` says otherwise.

See [`ScadRenderOptions`](#scadrenderoptions), [`ScadRender`](#scadrender).

```js
const { bytes, log } = await openscad.render(source, { parameters: { width: 60 }, name: "Box" });
thingport.download({ name: "box.3mf", data: bytes });
```

##### `openscad.includedFiles(source, read)`

```ts
openscad.includedFiles(source: string, read: (fileName: string) => Promise<string | null>): Promise<Record<string, string>>
```

The `.scad` files a script includes or uses, and what those include in turn, ready for `render()`'s `files`. A script that came with a model often needs the others kept beside it.

| Parameter | What it is                                                                                |
| --------- | ----------------------------------------------------------------------------------------- |
| `source`  | The script's text.                                                                        |
| `read`    | Reads a file by its name, without any folder; resolves to null when there's no such file. |

**Returns:** Each file's text, by the path the script asks for it by. What `read` couldn't find is left out, and the render's log says so.

```js
const files = await openscad.includedFiles(source, async (name) => {
  const file = related.find((candidate) => candidate.name === name);
  return file ? thingport.models.relatedText(id, file.id) : null;
});
const { bytes } = await openscad.render(source, { files });
```

##### `openscad.libraries`

```ts
openscad.libraries: string[]
```

The OpenSCAD libraries a script may include, by folder name.

##### `openscad.concurrency`

```ts
openscad.concurrency: number
```

How many renders to have in flight at once: one fewer than the machine has cores, from one to four.

##### `openscad.writeThreeMf(input, options?)`

```ts
openscad.writeThreeMf(input: SdkMesh | ThreeMfPart[], options?: { name?: string }): Uint8Array
```

One mesh, or several named parts, as the bytes of one 3MF file.

| Parameter | What it is                                                          |
| --------- | ------------------------------------------------------------------- |
| `input`   | A mesh, or a list of parts to place side by side (see `layoutRow`). |
| `options` | The model's name, which slicers show.                               |

See [`SdkMesh`](#sdkmesh), [`ThreeMfPart`](#threemfpart).

```js
const file = openscad.writeThreeMf(
  openscad.layoutRow([
    { mesh: a, name: "Lid" },
    { mesh: b, name: "Box" },
  ]),
);
```

##### `openscad.layoutRow(parts, options?)`

```ts
openscad.layoutRow(parts: ThreeMfPart[], options?: { gap?: number }): ThreeMfPart[]
```

Lays parts out in a row, in the order given, each standing on z = 0, so a 3MF of them doesn't have them inside one another.

| Parameter | What it is                                        |
| --------- | ------------------------------------------------- |
| `parts`   | The parts to place.                               |
| `options` | `gap`: millimetres between them, 5 when left out. |

**Returns:** The same parts, each with an `at`.

See [`ThreeMfPart`](#threemfpart).

##### `openscad.meshBounds(mesh)`

```ts
openscad.meshBounds(mesh: SdkMesh): { min: [number, number, number]; max: [number, number, number] }
```

A mesh's bounding box, in millimetres.

See [`SdkMesh`](#sdkmesh).

```js
const { min, max } = openscad.meshBounds(mesh);
const width = max[0] - min[0];
```

### `libraries`

_Widgets and tools_

```ts
thingport.libraries: SdkLibraryName[]
```

The names `library()` takes.

See [`SdkLibraryName`](#sdklibraryname).

## Tool only

### `tool`

_Tools only_

```ts
thingport.tool: { id: string | null; slug: string; name: string; version: string; source: "repo" | "own" }
```

The tool itself. `id` is null in the editor's preview of a tool not saved yet; `source` is `"repo"` for one installed from the repository and `"own"` for the user's own.

### `user`

_Tools only_

```ts
thingport.user: SdkPerson | null
```

Who's using the tool: the signed-in user, as the others see them, so a tool can say "you" with their own name and picture before they've shared anything. Null only where nobody is signed in.

See [`SdkPerson`](#sdkperson).

### `context`

_Tools only_

```ts
thingport.context: {
    modelId?: string;
    modelIds?: readonly string[];
    fileId?: string;
    command?: string;
    place?: "info" | "tab" | "image";
  }
```

What the tool was opened on, empty when it's opened from the Tools page. When one of its `commands` was picked on a model's page, `command` is that command's id and `modelId` the model; a command `on: "file"` also gets `fileId`, the file picked there, one of the model's `files`. A command `on: "selection"` gets `modelIds`, the selected models in grid order when the action was picked. A command with `window: false` gets its context in `run`. A part of a model's page (`modelPage` in the metadata) gets `modelId`, `fileId`, the file picked on the page, and `place`: `"info"`, `"tab"` or `"image"`. The part is drawn again when another file is picked.

```js
const { command, modelId, fileId } = thingport.context;
if (command === "estimate") measure(await thingport.models.file(modelId, fileId));
```

### `preview`

_Tools only_

```ts
thingport.preview?: { key: string; root: HTMLElement }
```

The static preview available to a model page's `modelImage` contribution when an overlay can be drawn. Draw on `root` to place elements over the preview. Use `key` to identify the gallery image or rendered plate on this model, and pass it to `shared.list` to match the preview on other copies.

```js
const { preview } = thingport;
if (preview) {
  preview.root.dataset.preview = preview.key;
}
```

### `storage`

_Tools only_

```ts
thingport.storage: SdkStorage
```

JSON kept for this user and this tool, so the window opens where they left it. In the editor's preview of a tool not saved yet, it lasts only as long as the preview.

#### `storage.get(key)`

```ts
thingport.storage.get(key: string): Promise<any>
```

What's kept under a key.

| Parameter | What it is                                                                  |
| --------- | --------------------------------------------------------------------------- |
| `key`     | 1 to 200 letters, digits, `.`, `-`, `:` and `_`, but not `.` or `..` alone. |

**Returns:** The value as it was kept, or `undefined` when nothing is.

```js
const last = (await thingport.storage.get("last")) ?? { width: 40 };
```

#### `storage.set(key, value)`

```ts
thingport.storage.set(key: string, value: unknown): Promise<void>
```

Keeps a value under a key, replacing what was there. At most 1 MB a value as JSON, 20 MB and 2,000 keys a tool.

| Parameter | What it is                                                                  |
| --------- | --------------------------------------------------------------------------- |
| `key`     | 1 to 200 letters, digits, `.`, `-`, `:` and `_`, but not `.` or `..` alone. |
| `value`   | Anything JSON can hold.                                                     |

```js
await thingport.storage.set("last", { width: 60 });
```

#### `storage.remove(key)`

```ts
thingport.storage.remove(key: string): Promise<void>
```

Forgets a key.

| Parameter | What it is |
| --------- | ---------- |
| `key`     | The key.   |

#### `storage.keys()`

```ts
thingport.storage.keys(): Promise<string[]>
```

Every key kept.

```js
const drafts = (await thingport.storage.keys()).filter((key) => key.startsWith("draft:"));
```

### `shared`

_Tools only_

```ts
thingport.shared: SdkShared
```

JSON the tool's users share with each other, each entry its writer's own, and the part of a model's page that shows the ones about it. In the editor's preview of a tool not saved yet, it reads nothing and keeps nothing.

#### `shared.list(options?)`

```ts
thingport.shared.list(options?: { prefix?: string; model?: string; before?: string; preview?: string }): Promise<SdkSharedEntry[]>
```

The entries the user may read, newest first: their own and everyone else's that reach them, 5,000 at most a read. When a read gives that many, there may be more: read again with `before` set to the last one's `cursor`.

| Parameter | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `options` | Use `prefix` to filter by the start of each key, `model` to find entries about that model or any copy of it (the same original or imported from the same page), and `before` to continue after an entry's cursor. To get `previewMatch` on the results, pass `thingport.preview.key` as `preview` along with `model` and the key prefix, which can be an empty string. Use keys of the form `<prefix><writer's model ID>:<preview key>:<suffix>`. |

See [`SdkSharedEntry`](#sdksharedentry).

```js
const queued = (await thingport.shared.list({ prefix: "job:", model: modelId })).filter((e) => !e.mine);
```

```js
// Every entry, however many there are.
let page = await thingport.shared.list();
const all = [...page];
while (page.length === 5000) {
  page = await thingport.shared.list({ before: page.at(-1).cursor });
  all.push(...page);
}
```

#### `shared.set(key, value, options?)`

```ts
thingport.shared.set(key: string, value: unknown, options?: { model?: string; lend?: boolean }): Promise<void>
```

Keeps one of the user's entries, replacing their entry under the key. At most 256 KB a value as JSON, 5 MB and 5,000 entries a user.

| Parameter | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`     | 1 to 200 letters, digits, `.`, `-`, `:` and `_`, but not `.` or `..` alone.                                                                                                                                                                                                                                                                                                                                                                   |
| `value`   | Anything JSON can hold.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `options` | `model`: the model it's about, one the user can open, so `list({ model })` finds it from that model or any copy of it. `lend`: in a tool whose metadata lends models, whether the entry opens that model (when it's the user's own) to the people their entries reach, to view, download and open in a slicer; `false` when left out. In a tool that allows helpers too, it opens only while the user lets those people change their entries. |

```js
await thingport.shared.set(`job:${id}`, job, { model: modelId, lend: true });
```

#### `shared.replace(previous, next, options?)`

```ts
thingport.shared.replace(previous: { key: string; store: "storage" | "shared"; value: unknown; lend?: boolean }, next: { key: string; store: "storage" | "shared"; value: unknown; model?: string; lend?: boolean } | null, options?: { owner?: string; notify?: { key: string; values?: Record<string, string | number>; tone?: SdkSeverity }; }): Promise<boolean>
```

Replaces one of the user's existing entries if its value still matches. Changing its key or store moves it atomically, with the destination store's normal limits. An occupied destination is left alone. Available for saved tools.

With `owner`, it changes someone else's shared entry instead, one the reader may change (`editable`): only its value and `lend`, under the same key, never removing it or giving it another model. The entry stays its writer's, so it counts against the writer's space, not the helper's.

| Parameter  | What it is                                                                                                                                                                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `previous` | The entry the user read, including its original JSON value, and for a shared entry its `lend`: a change to either since then refuses the replacement. Someone else's entry always compares `lend` (`false` when left out); the user's own compares it when it's given. |
| `next`     | Where to keep the new value, or `null` to delete the entry. A shared entry can name a model the user can open, and `lend` it as `set` does.                                                                                                                            |
| `options`  | `owner`: the writer's user id, for their entry. `notify`: with `owner`, a notification for the writer in your words, `key` one of your labels and `values` its placeholders; `{who}` is filled in with the helper's name. `tone` colours its icon.                     |

**Returns:** Whether the change succeeded. If the source is gone, has changed, or the move's destination is occupied, returns `false`.

See [`SdkSeverity`](#sdkseverity).

```js
await thingport.shared.replace(
  { key: entry.key, store: "shared", value: entry.value, lend: entry.lend },
  { key: entry.key, store: "shared", value: { ...entry.value, status: "printed" }, lend: entry.lend },
  { owner: entry.user.id, notify: { key: "notify.printed", values: { name: entry.value.name }, tone: "success" } },
);
```

#### `shared.remove(key)`

```ts
thingport.shared.remove(key: string): Promise<void>
```

Removes one of the user's entries.

| Parameter | What it is |
| --------- | ---------- |
| `key`     | The key.   |

#### `shared.audience()`

```ts
thingport.shared.audience(): Promise<SdkAudience>
```

Whom the user's entries reach now.

See [`SdkAudience`](#sdkaudience).

#### `shared.share(labels?)`

```ts
thingport.shared.share(labels?: SdkShareLabels): Promise<SdkAudience | null>
```

Opens Thingport's own dialog asking whom the user's entries reach: everyone who can use the tool, or only the people they pick; in a tool that allows helpers, also whether those people may change them.

| Parameter | What it is                                   |
| --------- | -------------------------------------------- |
| `labels`  | The tool's own words for the helpers choice. |

**Returns:** What they chose, or `null` when they closed it.

See [`SdkShareLabels`](#sdksharelabels), [`SdkAudience`](#sdkaudience).

#### `shared.onChange(listener)`

```ts
thingport.shared.onChange(listener: () => void): () => void
```

Calls `listener` when this tool's shared entries are changed on this page: by its window, a command, or one of its parts of a model's page. A part uses it to show the change at once.

**Returns:** A function that stops it.

```js
const stop = thingport.shared.onChange(() => void draw());
```

### `social()`

_Tools only_

```ts
thingport.social(): Promise<{ enabled: boolean; chats: boolean }>
```

Whether the instance's social features are on (`enabled`), and chats with them (`chats`): what lets users see each other's models, so a tool can offer what depends on that only while it works. It's the status as last known, at most about a minute old, so a change an admin makes elsewhere reaches the tool within that minute.

```js
const { enabled } = await thingport.social();
```

### `toolModels()`

_Tools only_

```ts
thingport.toolModels(): Promise<SdkToolModel[]>
```

The models a tool from the repository brings, by the keys its metadata gives them. An admin may install a tool without them, which is usual where they're large, so `printId` is null for one that isn't here yet. A user's own tool brings none.

See [`SdkToolModel`](#sdktoolmodel).

```js
const joint = (await thingport.toolModels()).find((model) => model.key === "joint");
```

### `fetchToolModels(keys)`

_Tools only_

```ts
thingport.fetchToolModels(keys: string[]): Promise<SdkToolModelsFetched>
```

Fetches the tool's models that aren't here yet and gives the user their copies. Ask for the few a piece of work needs, and only once the user has agreed to wait for them.

| Parameter | What it is        |
| --------- | ----------------- |
| `keys`    | The models' keys. |

**Returns:** What came, and why the rest didn't, in the provider's own words.

See [`SdkToolModelsFetched`](#sdktoolmodelsfetched).

```js
const { failed } = await thingport.fetchToolModels(["tile-8x8"]);
if (failed.length) thingport.ui.toast(failed[0].reason, "warning");
```

## Types

### `SdkTheme`

Thingport's colours and font, as the theme the user has on shows them.

| Field             | Type                | CSS variable      | What it is                                                                                                                                                                               |
| ----------------- | ------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`            | `"light" \| "dark"` |                   | Which theme is on.                                                                                                                                                                       |
| `primary`         | `string`            | `--tp-accent`     | The accent colour the user picked.                                                                                                                                                       |
| `primaryContrast` | `string`            | `--tp-accent-ink` | What reads on `primary`: white for most accents, dark for light ones such as amber. Text and icons on an accent-filled button take this, never `paper`, which is dark in the dark theme. |
| `background`      | `string`            | `--tp-background` | The page behind the panels and windows.                                                                                                                                                  |
| `paper`           | `string`            | `--tp-paper`      | The surface of a panel, a window or a card.                                                                                                                                              |
| `text`            | `string`            | `--tp-text`       | Body text.                                                                                                                                                                               |
| `textSecondary`   | `string`            | `--tp-text-muted` | Quieter text: hints, captions, counts.                                                                                                                                                   |
| `divider`         | `string`            | `--tp-divider`    | Lines and borders.                                                                                                                                                                       |
| `error`           | `string`            | `--tp-error`      | Something failed.                                                                                                                                                                        |
| `warning`         | `string`            | `--tp-warning`    | Something needs a look.                                                                                                                                                                  |
| `success`         | `string`            | `--tp-success`    | Something worked.                                                                                                                                                                        |
| `info`            | `string`            | `--tp-info`       | Something waiting, or to know about.                                                                                                                                                     |
| `fontFamily`      | `string`            | `--tp-font`       | The font stack Thingport's own text is set in.                                                                                                                                           |

### `SdkSize`

A size in pixels.

| Field    | Type     | What it is |
| -------- | -------- | ---------- |
| `width`  | `number` |            |
| `height` | `number` |            |

### `WidgetSize`

A dashboard panel's size: pixels, and the grid cells it covers.

| Field    | Type     | What it is                                                          |
| -------- | -------- | ------------------------------------------------------------------- |
| `width`  | `number` |                                                                     |
| `height` | `number` |                                                                     |
| `cols`   | `number` | Columns of the dashboard's grid, which is 12 wide on a wide screen. |
| `rows`   | `number` | Rows of the grid, each 64 px tall with 16 px between them.          |

### `SdkLanguage`

A language Thingport has.

| Field         | Type     | What it is                                                   |
| ------------- | -------- | ------------------------------------------------------------ |
| `code`        | `string` | Its code, as `language` gives it: `"en"`, `"lt"`.            |
| `label`       | `string` | Named in itself ("Lietuvių"), so it reads from any language. |
| `englishName` | `string` | Named in English.                                            |

### `SdkModel`

A model in the user's library.

| Field          | Type             | What it is                                                                                               |
| -------------- | ---------------- | -------------------------------------------------------------------------------------------------------- |
| `id`           | `string`         |                                                                                                          |
| `name`         | `string`         |                                                                                                          |
| `description`  | `string \| null` |                                                                                                          |
| `tags`         | `string[]`       |                                                                                                          |
| `thumbnail`    | `string \| null` | A picture of it, an address an `<img>` can show.                                                         |
| `files`        | `SdkModelFile[]` | Its 3D files (plates), in order.                                                                         |
| `relatedCount` | `number`         | How many files are kept beside it that aren't plates, so a list can be narrowed without asking for each. |
| `toolOwned`    | `boolean`        | Brought by a tool from the repository: it can be read, not changed.                                      |
| `createdAt`    | `string \| null` | When it was added, as an ISO 8601 date.                                                                  |

### `SdkModelFile`

One of a model's 3D files.

| Field     | Type                      | What it is                                                                                                                                                                                                    |
| --------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`      | `string`                  |                                                                                                                                                                                                               |
| `name`    | `string`                  | Its file name, with the extension: unique within its folder, not the whole model.                                                                                                                             |
| `folder`  | `string \| null`          | The folder of the model it's in, levels joined by "/" ("USB C version/Handles"); null at the top. A copy of the model keeps it, as it does the name.                                                          |
| `size`    | `number`                  | In bytes.                                                                                                                                                                                                     |
| `url`     | `string`                  | An address it can be read from as the user, e.g. by `fetch`.                                                                                                                                                  |
| `profile` | `SdkPrintProfile \| null` | The print profile this file is, where it's one: as Thingport read it from the provider's page and the 3MF, so it costs no request to the provider. Null for a file that isn't a profile, or one not read yet. |

### `SdkPrintProfile`

A print profile, as a model's page shows it.

| Field       | Type                                                                  | What it is                                                                                                        |
| ----------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `id`        | `string \| null`                                                      | The provider's id for it, the same in every copy of the model; null for a file whose own 3MF names the filaments. |
| `name`      | `string \| null`                                                      | Its title, as the provider or the 3MF names it.                                                                   |
| `printer`   | `string \| null`                                                      | The printer it's set up for ("Bambu Lab P1S").                                                                    |
| `filaments` | `SdkFilament[]`                                                       | Each filament it prints with, once, in the order the slicer has them.                                             |
| `plates`    | `{ index: number; name: string \| null; filaments: SdkFilament[] }[]` | Its build plates, numbered from 1, with the filaments each uses.                                                  |

### `SdkFilament`

A filament a print profile uses. Unknown facts are null.

| Field   | Type             | What it is                                               |
| ------- | ---------------- | -------------------------------------------------------- |
| `type`  | `string \| null` | The material, as the profile names it: "PLA", "PETG-CF". |
| `color` | `string \| null` | "#RRGGBB".                                               |
| `grams` | `number \| null` | How much the profile, or the plate, uses.                |
| `brand` | `string \| null` | Who makes it, where the profile says ("Bambu Lab").      |

### `SdkContentKind`

What a file is, by Thingport's table of file kinds: a 3D mesh, a laser project, a sliced print, a CAD source, an OpenSCAD script, a picture, a document, a licence, an archive and so on. Anything it doesn't know is `"other"`.

```ts
type SdkContentKind =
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
```

### `SdkRelatedFile`

A file kept beside a model rather than being one of its plates: a generator script, a readme, a diagram.

| Field         | Type                     | What it is                                                                                                   |
| ------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `id`          | `string`                 |                                                                                                              |
| `name`        | `string`                 |                                                                                                              |
| `type`        | `string`                 | Its MIME type.                                                                                               |
| `size`        | `number`                 | In bytes.                                                                                                    |
| `url`         | `string`                 |                                                                                                              |
| `contentKind` | `SdkContentKind \| null` | What the file is, e.g. `"script"` or `"document"`; null from a Thingport too old to say.                     |
| `folder`      | `string \| null`         | The folder its model's source kept it in, levels joined by "/" (e.g. "Instructions/Printed"); null for none. |

### `SdkModelPage`

A page of models.

| Field     | Type             | What it is                                                                |
| --------- | ---------------- | ------------------------------------------------------------------------- |
| `models`  | `SdkModel[]`     |                                                                           |
| `hasMore` | `boolean`        | More models match than this page holds: ask again with a larger `offset`. |
| `total`   | `number \| null` | How many match in all, where the server counted them.                     |

### `SdkSearchResult`

What `models.search` finds, as the search box shows it.

| Field         | Type                                                 | What it is |
| ------------- | ---------------------------------------------------- | ---------- |
| `models`      | `SdkModel[]`                                         |            |
| `collections` | `{ id: string; name: string; modelCount: number }[]` |            |
| `tags`        | `{ tag: string; count: number }[]`                   |            |

### `SdkCollection`

One of the user's collections.

| Field         | Type             | What it is                                          |
| ------------- | ---------------- | --------------------------------------------------- |
| `id`          | `string`         |                                                     |
| `name`        | `string`         |                                                     |
| `description` | `string \| null` |                                                     |
| `tags`        | `string[]`       |                                                     |
| `modelCount`  | `number`         |                                                     |
| `toolOwned`   | `boolean`        | A tool's own collection, which can't be saved into. |

### `SdkFileInput`

A file to save or hand over: its name, with the extension, and its content.

| Field   | Type                                               | What it is                                                                             |
| ------- | -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `name`  | `string`                                           | E.g. `"bin-2x3.stl"`.                                                                  |
| `data`  | `Blob \| ArrayBuffer \| ArrayBufferView \| string` | The content. A string is saved as UTF-8 text.                                          |
| `type?` | `string`                                           | Its MIME type. Left out, a `Blob`'s own type is used, else `application/octet-stream`. |

### `SdkModelQuery`

Which models a list holds, and which page of them.

| Field           | Type       | What it is                                        |
| --------------- | ---------- | ------------------------------------------------- |
| `q?`            | `string`   | Words to search for, as the models page searches. |
| `tags?`         | `string[]` | Only models with every one of these tags.         |
| `collectionId?` | `string`   | Only the models in this collection.               |
| `limit?`        | `number`   | How many to return: 1 to 200, 50 when left out.   |
| `offset?`       | `number`   | How many to skip, for the next page.              |

### `SdkPage`

A page of a collection's models.

| Field     | Type     | What it is                                      |
| --------- | -------- | ----------------------------------------------- |
| `limit?`  | `number` | How many to return: 1 to 200, 50 when left out. |
| `offset?` | `number` | How many to skip, for the next page.            |

### `SdkNewModel`

A model to make.

| Field           | Type             | What it is                             |
| --------------- | ---------------- | -------------------------------------- |
| `name`          | `string`         |                                        |
| `description?`  | `string`         |                                        |
| `tags?`         | `string[]`       |                                        |
| `collectionId?` | `string`         | A collection to save it into.          |
| `files`         | `SdkFileInput[]` | Its files, each a plate. At least one. |

### `SdkNewCollection`

A collection to make.

| Field          | Type       | What it is |
| -------------- | ---------- | ---------- |
| `name`         | `string`   |            |
| `description?` | `string`   |            |
| `tags?`        | `string[]` |            |

### `SdkConfirmOptions`

What a confirmation asks.

| Field           | Type      | What it is                                                                                 |
| --------------- | --------- | ------------------------------------------------------------------------------------------ |
| `title?`        | `string`  |                                                                                            |
| `message`       | `string`  |                                                                                            |
| `confirmLabel?` | `string`  | The confirming button's label: "Confirm" when left out, or "Delete" for a destructive one. |
| `destructive?`  | `boolean` | Shows the confirming button in the error colour, for something that can't be undone.       |

### `SdkPromptOptions`

What Thingport's question dialog (`ui.prompt`) asks.

| Field           | Type       | What it is                                                                                                |
| --------------- | ---------- | --------------------------------------------------------------------------------------------------------- |
| `title`         | `string`   |                                                                                                           |
| `message?`      | `string`   | A line under the title.                                                                                   |
| `model?`        | `string`   | A model to show under the title, by its picture and name: one the user can open.                          |
| `label?`        | `string`   | The text box's label.                                                                                     |
| `placeholder?`  | `string`   |                                                                                                           |
| `value?`        | `string`   | What's in the box to start with.                                                                          |
| `suggestions?`  | `string[]` | Words a click adds to the end of the text, such as "Colour: ", for a reply that has a usual shape.        |
| `confirmLabel?` | `string`   | The answering button's label: "OK" when left out.                                                         |
| `skipLabel?`    | `string`   | A second button that answers with no text, such as "Skip"; without it, there's only the answering button. |
| `maxLength?`    | `number`   | The longest answer, 2,000 characters when left out (at most 10,000).                                      |

### `SdkSeverity`

How a toast looks.

```ts
type SdkSeverity = "success" | "info" | "warning" | "error";
```

### `SdkToastOptions`

What a toast can carry besides its message.

| Field         | Type     | What it is                                                                                                                                                                                                                                                                      |
| ------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openModel?`  | `string` | A model's id: the toast gets an Open button that leaves for the model's page, as `ui.openModel` does, and stays up longer so it can be reached. Pass it whenever the toast says a model was saved or changed. An older Thingport instance shows the message without the button. |
| `openWindow?` | `string` | Label for a button opening the calling tool's window. Available from its commands and model page parts.                                                                                                                                                                         |

### `SdkToolModel`

A model a tool from the repository brings, as `toolModels()` lists it.

| Field     | Type             | What it is                                                                   |
| --------- | ---------------- | ---------------------------------------------------------------------------- |
| `key`     | `string`         | What the tool's metadata calls it.                                           |
| `name`    | `string`         |                                                                              |
| `source`  | `string \| null` | The page it's imported from, for one that isn't a file in the tool's folder. |
| `printId` | `string \| null` | The user's copy, to read with `models`; null while it isn't here.            |

### `SdkToolModelsFetched`

What `fetchToolModels` brought, and what it couldn't.

| Field    | Type                                | What it is                                                                      |
| -------- | ----------------------------------- | ------------------------------------------------------------------------------- |
| `ready`  | `string[]`                          | The keys that are here now.                                                     |
| `failed` | `{ key: string; reason: string }[]` | The rest, each with the provider's own reason, a daily download limit included. |

### `ExternalLibrary`

A library with types of its own, which this file doesn't repeat: see its own documentation.

```ts
type ExternalLibrary = any;
```

### `SdkLibraryName`

A library's name, as `library()` takes it.

```ts
type SdkLibraryName = keyof SdkLibraries;
```

### `SdkFont`

A typeface `library("fonts")` offers.

| Field   | Type     | What it is                                                                   |
| ------- | -------- | ---------------------------------------------------------------------------- |
| `id`    | `string` | What `bytes` and `load` take.                                                |
| `name`  | `string` | Its name, to show.                                                           |
| `group` | `string` | The kind of face it is, for a picker to group by: "Sans", "Serif", "Script"… |

### `ScadParameter`

A parameter an OpenSCAD script offers, as OpenSCAD's own customizer describes it.

| Field      | Type                                                      | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`     | `string`                                                  |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `group`    | `string`                                                  | The `/* [Group] */` heading it was declared under; "Parameters" for the ones before any heading.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `type`     | `"number" \| "string" \| "boolean" \| "vector" \| string` |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `initial`  | `unknown`                                                 | The value the script gives it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `caption?` | `string`                                                  | The comment above the declaration, which explains it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `min?`     | `number`                                                  |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `max?`     | `number`                                                  |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `step?`    | `number`                                                  |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `options?` | `{ name: string; value: unknown }[]`                      | Where the declaration ends in `// [a, b, c]`: a choice rather than free entry.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `widget?`  | `"color" \| "font" \| "file"`                             | A control OpenSCAD has no word for, in the spelling of MakerWorld, whose scripts use them. `"color"` holds a `"#rrggbb"` (declared with `// color`). `"font"` holds a typeface's name (`// font`), of which only the ones in `library("fonts")` are there to draw with; any other comes out in the plainest. `"file"` holds the name of a file the script reads (declared with a default called `default.png`, `.svg` or `.stl`), passed to `render()` in `files`; until there is one the script gets a plain stand-in. |
| `accept?`  | `string`                                                  | For a `"file"` widget, the file's extension: `".png"`, `".svg"` or `".stl"`.                                                                                                                                                                                                                                                                                                                                                                                                                                            |

### `ScadParameters`

What an OpenSCAD script offers.

| Field        | Type              | What it is |
| ------------ | ----------------- | ---------- |
| `title`      | `string`          |            |
| `parameters` | `ScadParameter[]` |            |

### `ScadFormat`

The formats a render can come back as. `"mesh"` is the geometry alone, with no file built from it.

```ts
type ScadFormat = "3mf" | "mesh" | "stl" | "obj" | "off" | "amf";
```

### `ScadRenderOptions`

How to render a script.

| Field         | Type                                   | What it is                                                                                                   |
| ------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `parameters?` | `Record<string, unknown>`              | By parameter name, as `parameters()` gives them. Anything left out keeps the script's own value.             |
| `files?`      | `Record<string, Uint8Array \| string>` | The files the script reads, by the name a `"file"` parameter was set to, or as `includedFiles()` gives them. |
| `format?`     | `ScadFormat`                           | `"3mf"` when left out.                                                                                       |
| `name?`       | `string`                               | The title written into a 3MF, which slicers show. Ignored by the other formats.                              |
| `signal?`     | `AbortSignal`                          | Cancels the render: the worker running it is let go there and then.                                          |

### `ScadRender`

What a render produced: the file, and everything the engine said while making it.

| Field     | Type         | What it is                                                                                                                                             |
| --------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bytes`   | `Uint8Array` |                                                                                                                                                        |
| `log`     | `string[]`   | Warnings and errors, in the order they were printed. A typeface Thingport doesn't carry isn't among them: it comes out in the plainest without a word. |
| `seconds` | `number`     | Seconds the engine spent.                                                                                                                              |
| `mesh?`   | `SdkMesh`    | The geometry behind the bytes, for the formats Thingport builds itself (3MF and mesh).                                                                 |

### `SdkMesh`

A triangle mesh, in millimetres.

| Field        | Type           | What it is                                                                                         |
| ------------ | -------------- | -------------------------------------------------------------------------------------------------- |
| `vertices`   | `Float64Array` | Flat x, y, z triples.                                                                              |
| `triangles`  | `Uint32Array`  | Flat vertex-index triples.                                                                         |
| `palette?`   | `string[]`     | The distinct colours the script gave the model, as `"#rrggbb"`; absent where it never coloured it. |
| `colors?`    | `Uint16Array`  | One entry per triangle, indexing `palette`. Present whenever `palette` is.                         |
| `uncolored?` | `number`       | The `palette` entry standing in for the faces the script never coloured, where it coloured some.   |

### `ThreeMfPart`

One of the things a 3MF holds.

| Field   | Type                                   | What it is                                                                                                                                     |
| ------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `mesh`  | `SdkMesh`                              |                                                                                                                                                |
| `name?` | `string`                               | What a slicer's object list calls it. A count belongs here, "8x8 Core Tile x4", since a 3MF holds one copy of a shape however many are wanted. |
| `at?`   | `{ x: number; y: number; z?: number }` | Millimetres from the origin. Left out, the part stays where its mesh is, so several land on top of each other: see `layoutRow`.                |

### `SdkPerson`

Another of the instance's users, as a tool sees them: never their email.

| Field       | Type             | What it is |
| ----------- | ---------------- | ---------- |
| `id`        | `string`         |            |
| `name`      | `string`         |            |
| `avatarUrl` | `string \| null` |            |

### `SdkSharedEntry`

One of the entries the tool's users share, as the reader sees it.

| Field           | Type                | What it is                                                                                                                                                          |
| --------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`           | `string`            |                                                                                                                                                                     |
| `value`         | `any`               |                                                                                                                                                                     |
| `user`          | `SdkPerson \| null` | Who wrote it.                                                                                                                                                       |
| `mine`          | `boolean`           | Whether the reader wrote it.                                                                                                                                        |
| `editable`      | `boolean`           | Whether the reader may change it: their own, or, in a tool that allows helpers, one whose writer lets the people theirs reach change them (`replace` with `owner`). |
| `modelId`       | `string \| null`    | The model it's about, as its writer has it: another user's id may not be one the reader can open.                                                                   |
| `lend`          | `boolean`           | Whether it lends that model to the people it reaches (`set` with `lend`). Pass it back in `replace`'s `previous`.                                                   |
| `previewMatch?` | `boolean`           | Whether the entry refers to the requested preview, including on an equivalent model copy.                                                                           |
| `updatedAt`     | `string`            |                                                                                                                                                                     |
| `cursor`        | `string`            | Where it is in the order a read gives: `before` in the next read, for the entries after it.                                                                         |

### `SdkShareLabels`

A tool's own words for the sharing dialog's helpers choice, each in place of Thingport's general one.

| Field   | Type     | What it is                                                                                        |
| ------- | -------- | ------------------------------------------------------------------------------------------------- |
| `see?`  | `string` | Only seeing the user's entries, as "See my prints".                                               |
| `help?` | `string` | Seeing and changing them, as "See and print them".                                                |
| `hint?` | `string` | What helpers may do, shown once they're allowed. Say whether models open to them (`lendsModels`). |

### `SdkAudience`

Whom the user's shared entries in this tool reach: everyone who can use it, or only `people`.

| Field         | Type              | What it is                                                                                                                                                                                                                                                                                          |
| ------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `everyone`    | `boolean`         |                                                                                                                                                                                                                                                                                                     |
| `people`      | `SdkPerson[]`     |                                                                                                                                                                                                                                                                                                     |
| `helpers`     | `boolean \| null` | Whether those people may change the user's entries too; `null` where the tool doesn't allow helpers.                                                                                                                                                                                                |
| `lendsModels` | `boolean`         | Whether the tool can open the user's models to those people: it lends models, and the instance's social features are on. It leaves `helpers` out, so a sharing dialog can say what allowing them would do: in a tool that allows helpers, entries open models only while `helpers` is true as well. |

<!-- /sdk:reference -->
