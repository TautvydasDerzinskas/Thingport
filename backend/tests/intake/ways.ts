import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Express } from "express";
import request from "supertest";
import { STORAGE } from "../../src/config";
import { prisma } from "../../src/db";
import { isJunk, keptFileName, normalizeFileName, numberedName, type NormalName } from "../../src/files/names";
import { folderInModel, type PlannedModel } from "../../src/intake/plan";
import { DEFAULT_MCP_TOOL_NAMES } from "../../src/mcp/tools";
import { consumeFolder, NOT_IMPORTED_DIR, setConsumeSettings } from "../../src/services/consumeService";
import { binary, html, json, type FetchHandler } from "../providers/support";
import { contentOf, filesOf, type FileTree } from "./files";
import type { Way } from "./cases";

// Each way in, driven as its callers drive it: the routes a client calls, the MCP tools, the consume folder on a
// folder of its own, and imports with every site's answer stubbed. What each made is read back from the database, so
// a case sees exactly what a person would find in their library afterwards.

export type Account = { id: string; session: string };

/** A model as its owner finds it: its plates in order (P), then its other files: the prepared print (PP), supporting
 *  files (S) and the LICENSE.txt Thingport writes (L), any not on the disk marked missing; and how many photos its
 *  gallery has. */
export type Model = { name: string; folder?: string; files: string[]; photos: number };

/** What a way in made of a case: the models (or the model added to), what it refused and why, and the files it named
 *  as left out (the consume folder's "Not imported", a zip job's failed entries). */
export type Outcome = { refused?: string; models: Model[]; left?: string[] };

/** An outcome as the cases table writes it: what was refused first, a line per model, then what was left out. */
export function linesOf(outcome: Outcome): string[] {
  const photos = (count: number) => (count ? `, ${count} photo${count === 1 ? "" : "s"}` : "");
  return [
    ...(outcome.refused ? [`✕ ${outcome.refused}`] : []),
    ...outcome.models.map(
      (model) =>
        `${model.name}${model.folder ? ` (in ${model.folder})` : ""}: ${model.files.join(", ") || "no files"}${photos(model.photos)}`,
    ),
    ...(outcome.left?.length ? [`left: ${outcome.left.join(", ")}`] : []),
  ];
}

let accounts = 0;

export async function register(app: Express, label: string): Promise<Account> {
  const email = `intake-${label.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${Date.now()}-${accounts++}@example.com`;
  const res = await request(app).post("/api/register").send({ displayName: "Intake", email, password: "password123" });
  if (res.status !== 200) throw new Error(`register: ${res.status} ${JSON.stringify(res.body)}`);
  return { id: res.body.user.id, session: res.body.token };
}

const auth = (account: Account, token = account.session) => ({ Authorization: `Bearer ${token}` });

const refusal = (res: { status: number; body: { detail?: string } }) => `${res.status} ${res.body.detail ?? ""}`.trim();

/** The user's models, oldest first, as their library shows them: plates in order, then the files beside them. */
export async function modelsOf(userId: string): Promise<Model[]> {
  const prints = await prisma.print.findMany({
    where: { userId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: {
      plates: { orderBy: { position: "asc" } },
      files: true,
      previewImages: { where: { generated: false } },
    },
  });
  // A file the row names but the disk doesn't hold says so: an outcome is what someone could open, not only its rows.
  const named = (file: { folder: string | null; filename: string }, at: string) =>
    `${file.folder ? `${file.folder}/${file.filename}` : file.filename}${fs.existsSync(at) ? "" : " (missing)"}`;
  // "PP" only for the model's own prepared print; "pp" for a file kept as one that the model doesn't point at.
  const role = { PREPARED: "pp", SUPPORTING: "S", LICENSE: "L" } as const;
  const categories = new Map(
    (await prisma.category.findMany({ where: { userId } })).map((category) => [category.id, category]),
  );
  /** The library folders a model is filed in, outermost first. */
  const folderOf = (id: string | null): string | undefined => {
    const names: string[] = [];
    for (let at = id ? categories.get(id) : undefined; at; at = at.parentId ? categories.get(at.parentId) : undefined) {
      names.unshift(at.name);
    }
    return names.length ? names.join("/") : undefined;
  };
  return prints.map((print) => {
    const model: Model = {
      name: print.title || print.name,
      files: [
        ...print.plates.map((plate) => `P ${named(plate, plate.sourcePath ?? path.join(STORAGE, plate.storagePath))}`),
        ...print.files
          .map(
            (file) =>
              `${print.preparedFileId === file.id ? "PP" : role[file.role]} ${named(file, path.join(STORAGE, file.storagePath))}`,
          )
          .toSorted(),
      ],
      photos: print.previewImages.length,
    };
    const folder = folderOf(print.categoryId);
    if (folder) model.folder = folder;
    return model;
  });
}

/** The files of a folder below `root`, by path from it, sorted. */
function listed(root: string): string[] {
  if (!fs.existsSync(root)) return [];
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else out.push(path.relative(root, abs).split(path.sep).join("/"));
    }
  };
  walk(root);
  return out.toSorted();
}

/** The tree's files on a multipart request by name alone, as a browser sends them: an upload has no folders. */
async function attachAll(req: request.Test, tree: FileTree, seed: string, field: string) {
  for (const file of await filesOf(tree, seed)) req.attach(field, file.bytes, { filename: path.basename(file.path) });
  return req;
}

async function writeTree(dir: string, tree: FileTree, seed: string) {
  for (const file of await filesOf(tree, seed)) {
    const abs = path.join(dir, file.path);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, file.bytes);
  }
}

async function base64Files(tree: FileTree, seed: string) {
  return (await filesOf(tree, seed)).map((file) => ({
    name: path.basename(file.path),
    base64: file.bytes.toString("base64"),
  }));
}

type FileAnswer = { name: string; ok: boolean; code?: string; id?: string; filename?: string; kind?: string };

/** The files a call adding them left out, by each one's own answer. Each file is answered at its place by the name it
 *  was sent as, and refused as junk only when it's junk (left out by design): a file left unanswered, answered for
 *  another or refused as junk when it isn't, is a finding. */
function leftOut(sent: string[], results: FileAnswer[]): string[] {
  if (results.length !== sent.length) throw new Error(`${sent.length} files sent, ${results.length} answered`);
  for (const [at, result] of results.entries()) {
    if (result.name !== sent[at]) throw new Error(`${sent[at]} answered as ${result.name}`);
    if (typeof result.ok !== "boolean") throw new Error(`${result.name} answered ok as ${JSON.stringify(result.ok)}`);
    // Junk as the server reads it: by the name as sent or as it'd be kept (" .DS_Store ").
    const junk = isJunk(result.name) || isJunk(normalizeFileName(result.name));
    if (result.code === "junk" && !junk) throw new Error(`${result.name} refused as junk`);
    if (junk && (result.ok !== false || result.code !== "junk")) {
      throw new Error(`${result.name} is junk, not refused as junk`);
    }
  }
  return results.filter((result) => !result.ok && result.code !== "junk").map((result) => result.name);
}

/** The ids of the model's rows, plates and files. */
async function rowIds(printId: string): Promise<Set<string>> {
  const [plates, files] = await Promise.all([
    prisma.plate.findMany({ where: { printId }, select: { id: true } }),
    prisma.printFile.findMany({ where: { printId }, select: { id: true } }),
  ]);
  return new Set([...plates, ...files].map((row) => row.id));
}

/** Whether a row's name is the one a file sent as `name` is kept under: numbered apart (" (2)") when that was taken, a
 *  scene's as its .glb. */
function keptAs(filename: string, name: string): boolean {
  const kept = keptFileName(normalizeFileName(name)).replace(/\.gltf$/i, ".glb") as NormalName;
  const got = filename.toLowerCase();
  if (got === kept.toLowerCase()) return true;
  // Numbered as the server numbers it: near the length limit, its stem is cut to make room for " (n)".
  // The number before the whole extension: "Benchy (2).gcode.3mf".
  const n = / \((\d+)\)(\..*)?$/.exec(filename)?.[1];
  return n !== undefined && got === numberedName(kept, Number(n)).toLowerCase();
}

/** Each saved file's answer names its own row, one the call made, with that row's name and kind and the name the file
 *  is kept under; a scene packed with the files it names answers each of them as it answered itself, with its .glb. A
 *  file it took has no row of its own, so nothing else would tell a wrong answer for it; one two scenes share answers
 *  with the first that went in. `before`: the model's rows before the call. */
async function answersNameTheirRows(
  printId: string,
  sent: { name: string; bytes: Buffer }[],
  results: FileAnswer[],
  before: Set<string>,
): Promise<void> {
  for (const result of results) {
    if (!result.ok) continue;
    if (result.id && before.has(result.id)) {
      throw new Error(`${result.name} answered with a row the model held before: ${JSON.stringify(result)}`);
    }
    const plate = result.id ? await prisma.plate.findFirst({ where: { id: result.id, printId } }) : null;
    const row = result.id && !plate ? await prisma.printFile.findFirst({ where: { id: result.id, printId } }) : null;
    const saved = plate
      ? { filename: plate.filename, kind: "plate" }
      : row
        ? { filename: row.filename, kind: row.role === "PREPARED" ? "prepared" : "supporting" }
        : null;
    if (!saved || saved.filename !== result.filename || saved.kind !== result.kind) {
      throw new Error(`${result.name} answered as ${JSON.stringify(result)}, not as a file the model holds`);
    }
  }
  const answered = new Set<number>();
  for (const [at, file] of sent.entries()) {
    const scene = results[at];
    // Packed as it'd be kept: "scene.gltf " is a scene too.
    if (!normalizeFileName(file.name).toLowerCase().endsWith(".gltf") || !scene?.ok) continue;
    if (!scene.filename?.toLowerCase().endsWith(".glb")) {
      throw new Error(`${scene.name} answered as ${JSON.stringify(scene)}, not as the .glb saved for it`);
    }
    let uris: string[] = [];
    try {
      const sceneJson = JSON.parse(file.bytes.toString("utf8")) as {
        buffers?: { uri?: string }[];
        images?: { uri?: string }[];
      };
      uris = [...(sceneJson.buffers ?? []), ...(sceneJson.images ?? [])].flatMap((one) => (one.uri ? [one.uri] : []));
    } catch {
      continue;
    }
    // As the packer takes them: the name spelled exactly, else one kept as it ("mesh.bin " for a scene's "mesh.bin").
    const companions = new Set<number>();
    for (const uri of uris) {
      const name = path.posix.basename(decodeURIComponent(uri));
      const others = [...sent.entries()].filter(([other]) => other !== at);
      const exact = others.filter(([, part]) => part.name === name);
      const kept = exact.length
        ? exact
        : others.filter(([, part]) => normalizeFileName(part.name) === normalizeFileName(name));
      for (const [other] of kept) companions.add(other);
    }
    for (const [other, part] of sent.entries()) {
      if (answered.has(other) || !companions.has(other)) continue;
      answered.add(other);
      const got = results[other];
      const same = got?.ok && got.id === scene.id && got.filename === scene.filename && got.kind === scene.kind;
      if (!same) throw new Error(`${part.name} answered as ${JSON.stringify(got)}, not as its scene ${scene.name}`);
    }
  }
  // Every other file its own row, under its own name: one answered with another's isn't answered at all.
  const owners = new Map<string, string>();
  for (const [at, result] of results.entries()) {
    if (!result.ok || answered.has(at)) continue;
    if (!keptAs(result.filename ?? "", sent[at].name)) {
      throw new Error(`${result.name} answered as ${JSON.stringify(result)}, not under the name it's kept as`);
    }
    const owner = owners.get(result.id ?? "");
    if (owner !== undefined) throw new Error(`${result.name} answered with ${owner}'s row`);
    owners.set(result.id ?? "", result.name);
  }
}

function mcpCall(app: Express, token: string, name: string, args: Record<string, unknown>) {
  return request(app)
    .post("/api/mcp")
    .set("Accept", "application/json, text/event-stream")
    .set("Content-Type", "application/json")
    .set({ Authorization: `Bearer ${token}` })
    .send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
    .then((res) => {
      const result = res.body.result as { isError?: boolean; content: { text: string }[] } | undefined;
      if (!result) throw new Error(`MCP ${name}: ${res.status} ${JSON.stringify(res.body)}`);
      return { isError: Boolean(result.isError), text: result.content[0]?.text ?? "" };
    });
}

async function mcpToken(app: Express, account: Account): Promise<string> {
  const res = await request(app)
    .post("/api/profile/api-token")
    .set(auth(account))
    .send({ mcp_tools: [...DEFAULT_MCP_TOOL_NAMES, "upload_model", "add_model_files"] });
  if (res.status !== 200) throw new Error(`api token: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.token;
}

/** A model of the user's to add files to: one plate, Base.stl. */
async function baseModel(app: Express, account: Account, seed: string): Promise<string> {
  const res = await attachAll(request(app).post("/api/upload").set(auth(account)), { "Base.stl": null }, seed, "files");
  if (res.status !== 200) throw new Error(`base model: ${refusal(res)}`);
  return res.body.prints[0].id;
}

export type WayContext = {
  app: Express;
  /** Answers fetches for the current case: what a stubbed site or link serves. */
  serve(handler: FetchHandler): void;
};

/** The URL a case's link files are served at. */
const linkUrl = (seed: string, name: string) =>
  `https://downloads.example.com/${encodeURIComponent(seed)}/${name.split("/").map(encodeURIComponent).join("/")}`;

/** Serves the tree's files at their links. An index.html is a page linking the others, in the tree's order. */
async function serveFiles(ctx: WayContext, tree: FileTree, seed: string) {
  const files = await filesOf(tree, seed);
  const byUrl = new Map(files.map((file) => [linkUrl(seed, file.path), file]));
  const page = `<html><body>${files
    .filter((file) => file.path !== "index.html")
    .map((file) => `<a href="${linkUrl(seed, file.path)}">${file.path}</a>`)
    .join(" ")}</body></html>`;
  ctx.serve((call) => {
    const file = byUrl.get(call.url.href);
    if (!file) return undefined;
    return file.path === "index.html" ? html(page) : binary(file.bytes);
  });
}

/** The Thing a site case imports: its files are the case's, listed as Thingiverse lists a Thing's files. */
export const THINGIVERSE_TOKEN = "intake-access-token";
let things = 0;

/** `license` is the name Thingiverse's API gives a Thing's licence; without it, the Thing names none. */
async function serveThing(ctx: WayContext, tree: FileTree, seed: string, license?: string): Promise<string> {
  const thingId = String(9_400_000 + things++);
  const cdn = (name: string) => `https://cdn.thingiverse.com/assets/intake/${thingId}/${encodeURIComponent(name)}`;
  const files = await filesOf(tree, seed);
  const detail = {
    id: Number(thingId),
    name: "Thing",
    description: "A Thing for the intake cases.",
    ...(license ? { license } : {}),
    tags: [],
    thumbnail: `https://cdn.thingiverse.com/renders/intake/${thingId}/thumb.png`,
    default_image: { url: `https://cdn.thingiverse.com/renders/intake/${thingId}/cover.png` },
    categories_url: `https://api.thingiverse.com/things/${thingId}/categories`,
    creator: { id: 77, name: "IntakeCreator", public_url: "https://www.thingiverse.com/IntakeCreator" },
    zip_data: {
      files: files.map((file) => ({ name: path.basename(file.path), url: cdn(path.basename(file.path)) })),
      images: [{ name: "render.png", url: `https://cdn.thingiverse.com/renders/intake/${thingId}/render.png` }],
    },
  };
  const bytes = new Map(files.map((file) => [cdn(path.basename(file.path)), file.bytes]));
  ctx.serve((call) => {
    const url = call.url.href;
    if (url.startsWith(`https://api.thingiverse.com/things/${thingId}/categories`)) return json([]);
    if (url.startsWith(`https://api.thingiverse.com/things/${thingId}`)) return json(detail);
    const file = bytes.get(url);
    return file ? binary(file) : undefined;
  });
  return `https://www.thingiverse.com/thing:${thingId}`;
}

/** An archive as the web app imports one (useUploadImport): staged on the server, then every entry imported as the dry
 *  run proposes, as the web app does where the files couldn't split and as its dialog starts where they could. */
async function uploadArchive(
  app: Express,
  account: Account,
  bytes: Buffer,
  filename: string,
  categoryId?: string,
): Promise<Omit<Outcome, "models">> {
  const staged = await request(app).post("/api/upload/archive").set(auth(account)).attach("file", bytes, { filename });
  if (staged.status !== 200) return { refused: refusal(staged) };
  const entries = (staged.body.entries as { path: string }[]).map((entry) => entry.path);
  const started = await request(app)
    .post(`/api/upload/archive/${staged.body.id}/import`)
    .set(auth(account))
    .send({ entries, mode: staged.body.default_mode, category_id: categoryId });
  if (started.status !== 202) return { refused: refusal(started) };
  for (let i = 0; i < 500; i++) {
    const status = await request(app).get(`/api/upload/archive/${staged.body.id}`).set(auth(account));
    if (status.body.state === "done" || status.body.state === "failed") {
      const failed = status.body.failed as string[];
      return {
        ...(status.body.state === "failed"
          ? { refused: `import failed: ${status.body.error?.detail ?? ""}`.trim() }
          : {}),
        ...(failed.length ? { left: failed } : {}),
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("the archive import did not finish");
}

/** The library folder at `segments` below the top, made where it isn't there yet, as the web app files a model. */
async function categoryAt(app: Express, account: Account, segments: readonly string[]): Promise<string | undefined> {
  let parent: string | undefined;
  for (const name of segments) {
    const known = await prisma.category.findFirst({ where: { userId: account.id, name, parentId: parent ?? null } });
    if (known) {
      parent = known.id;
      continue;
    }
    const made = await request(app)
      .post("/api/categories")
      .set(auth(account))
      .send({ name, tags: [], parent_id: parent });
    if (made.status !== 200 && made.status !== 201)
      throw new Error(`category: ${made.status} ${JSON.stringify(made.body)}`);
    parent = made.body.id as string;
  }
  return parent;
}

/** A pick or a folder as the web app sends it (useUploadImport): the server's plan in `mode`, then one request per
 *  model, filed in its folders' library folder, each file in its folder in the model. */
async function webUpload(app: Express, account: Account, tree: FileTree, seed: string, mode: "folder" | "files") {
  // A folder's files go in name order, as the web app sorts them (uploadFlow.ts); a pick of loose files as picked.
  const read = await filesOf(tree, seed);
  const files = read.some((file) => file.path.includes("/"))
    ? read.toSorted((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: "base" }))
    : read;
  const planned = await request(app)
    .post("/api/upload/plan")
    .set(auth(account))
    .send({ paths: files.map((file) => file.path), sizes: files.map((file) => file.bytes.length) });
  if (planned.status !== 200) return { refused: refusal(planned), models: await modelsOf(account.id) };
  const { models, skipped } = planned.body.plans[mode] as { models: PlannedModel[]; skipped: string[] };
  const bytes = new Map(files.map((file) => [file.path, file.bytes]));
  const refused: string[] = [];
  // A zip or tar no model takes is read as an archive of its own, as the plan names them; anything else is left out.
  const opened = new Set(planned.body.archives as string[]);
  const archives = skipped.filter((file) => opened.has(file));
  const left = skipped.filter((file) => !opened.has(file));
  for (const model of models) {
    const req = request(app).post("/api/upload").set(auth(account)).field("mode", "multiplate");
    const name = model.name ?? (model.root ? path.posix.basename(model.root) : undefined);
    if (name) req.field("name", name);
    const category = await categoryAt(app, account, model.category);
    if (category) req.field("category_id", category);
    const folders = model.files.map((file) => folderInModel(file, model));
    if (folders.some(Boolean)) req.field("folders", JSON.stringify(folders));
    for (const file of model.files) req.attach("files", bytes.get(file)!, { filename: path.posix.basename(file) });
    const res = await req;
    if (res.status !== 200) refused.push(refusal(res));
    left.push(...((res.body.skipped as { name: string }[] | undefined)?.map((one) => one.name) ?? []));
  }
  for (const file of archives) {
    const category = await categoryAt(
      app,
      account,
      path.posix
        .dirname(file)
        .split("/")
        .filter((part) => part !== "."),
    );
    const archive = await uploadArchive(app, account, bytes.get(file)!, path.posix.basename(file), category);
    if (archive.refused) refused.push(archive.refused);
    left.push(...(archive.left ?? []));
  }
  return {
    ...(refused.length ? { refused: refused.join("; ") } : {}),
    models: await modelsOf(account.id),
    ...(left.length ? { left } : {}),
  };
}

async function importLink(ctx: WayContext, account: Account, url: string) {
  return request(ctx.app).post("/api/import").set(auth(account)).send({ url });
}

async function waitForJob(jobId: string) {
  for (let i = 0; i < 500; i++) {
    const job = await prisma.importJob.findUnique({ where: { id: jobId } });
    if (job && job.status !== "RUNNING" && job.status !== "QUEUED") return job;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`the import job ${jobId} did not finish`);
}

async function waitForRepair(ctx: WayContext, account: Account) {
  for (let i = 0; i < 500; i++) {
    const res = await request(ctx.app).get("/api/prints/repair/run").set(auth(account));
    if (!res.body.run?.running) return res.body.run;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("the repair did not finish");
}

/** Runs `tree` through `way` for a new user of its own, and reads back what it made. */
export async function runWay(ctx: WayContext, way: Way, tree: FileTree, seed: string): Promise<Outcome> {
  const { app } = ctx;
  const account = await register(app, seed);
  const made = () => modelsOf(account.id);
  // What an upload skipped among files that made models is what it set aside, named.
  const answer = async (res: { status: number; body: { detail?: string; skipped?: { name: string }[] } }) => {
    const left = res.body.skipped?.map((one) => one.name) ?? [];
    return res.status === 200 || res.status === 202
      ? { models: await made(), ...(left.length ? { left } : {}) }
      : { refused: refusal(res), models: await made() };
  };

  switch (way) {
    case "upload":
    case "upload-separate": {
      const req = request(app).post("/api/upload").set(auth(account));
      const count = (await filesOf(tree, seed)).length;
      if (way === "upload-separate") req.field("mode", "separate");
      else if (count > 1) req.field("mode", "multiplate");
      return answer(await attachAll(req, tree, seed, "files"));
    }

    case "web-folders":
    case "web-files":
      return webUpload(app, account, tree, seed, way === "web-folders" ? "folder" : "files");

    case "mcp-upload": {
      const token = await mcpToken(app, account);
      const result = await mcpCall(app, token, "upload_model", { files: await base64Files(tree, seed) });
      return result.isError ? { refused: result.text, models: await made() } : { models: await made() };
    }

    case "consume-files":
    case "consume-folders": {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thingport-intake-"));
      try {
        await setConsumeSettings({ mode: way === "consume-files" ? "separate" : "folder", userId: account.id });
        await writeTree(dir, tree, seed);
        await consumeFolder(dir);
        const left = listed(path.join(dir, NOT_IMPORTED_DIR));
        return { models: await made(), ...(left.length ? { left } : {}) };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }

    case "add-plates": {
      const id = await baseModel(app, account, seed);
      const res = await attachAll(request(app).post(`/api/print/${id}/plates`).set(auth(account)), tree, seed, "files");
      return answer(res);
    }

    case "add-file": {
      // All of them in one request, as the model page sends them; one sent as `file` is the same file on its own.
      const id = await baseModel(app, account, seed);
      const before = await rowIds(id);
      let req = request(app).post(`/api/print/${id}/files`).set(auth(account));
      const sent = await filesOf(tree, seed);
      for (const file of sent) {
        req = req.attach("files", file.bytes, { filename: path.basename(file.path) });
      }
      const res = await req;
      // An addition answers each file at once: a 202 would be an answer with none of theirs.
      if (res.status === 202) throw new Error("add-file answered 202, without each file's answer");
      if (res.status !== 200) return answer(res);
      // A 200 is one file saved at least: each file's own answer tells the rest.
      const results = res.body.results as FileAnswer[];
      const left = leftOut(
        sent.map((file) => path.basename(file.path)),
        results,
      );
      await answersNameTheirRows(
        id,
        sent.map((file) => ({ name: path.basename(file.path), bytes: file.bytes })),
        results,
        before,
      );
      return { models: await made(), ...(left.length ? { left } : {}) };
    }

    case "mcp-add": {
      const id = await baseModel(app, account, seed);
      const token = await mcpToken(app, account);
      const files = await base64Files(tree, seed);
      const before = await rowIds(id);
      const result = await mcpCall(app, token, "add_model_files", { model_id: id, files });
      if (result.isError) return { refused: result.text, models: await made() };
      // Answered as the REST route is: a file of the call can fail without the call being an error.
      const { results } = JSON.parse(result.text) as { results: FileAnswer[] };
      const left = leftOut(
        files.map((file) => file.name),
        results,
      );
      await answersNameTheirRows(
        id,
        files.map((file) => ({ name: file.name, bytes: Buffer.from(file.base64, "base64") })),
        results,
        before,
      );
      return { models: await made(), ...(left.length ? { left } : {}) };
    }

    case "link":
    case "zip-link": {
      await serveFiles(ctx, tree, seed);
      const [first] = Object.keys(tree);
      return answer(await importLink(ctx, account, linkUrl(seed, first)));
    }

    case "zip-entries": {
      await serveFiles(ctx, tree, seed);
      const url = linkUrl(seed, Object.keys(tree)[0]);
      const listedEntries = await request(app).post("/api/import/zip/entries").set(auth(account)).send({ url });
      if (listedEntries.status !== 200) return answer(listedEntries);
      // Every entry ticked, as Grab's "Choose files" sends them.
      const entries = (listedEntries.body.entries as { path: string }[]).map((entry) => entry.path);
      const started = await request(app).post("/api/import/zip").set(auth(account)).send({ url, entries });
      if (started.status !== 202) return answer(started);
      const job = await waitForJob(started.body.job_id);
      return {
        models: await made(),
        ...(job.failedCount ? { left: [`${job.failedCount} of ${entries.length} entries failed`] } : {}),
        ...(job.status === "ERROR" ? { refused: `job failed: ${job.errorMessage ?? ""}`.trim() } : {}),
      };
    }

    case "upload-zip": {
      // The zip picked in the web app: read on the server, then every entry imported as the dry run proposes, as the
      // web app does where the files couldn't split and its dialog starts where they could.
      const [zip] = await filesOf(tree, seed);
      const archive = await uploadArchive(app, account, zip.bytes, zip.path);
      return { ...archive, models: await made() };
    }

    case "site": {
      const url = await serveThing(ctx, tree, seed);
      return answer(await importLink(ctx, account, url));
    }

    case "repair": {
      // A Thing with a licence, so the model has a LICENSE.txt for the repair to write again.
      const url = await serveThing(ctx, tree, seed, "Creative Commons - Attribution");
      const imported = await importLink(ctx, account, url);
      if (imported.status !== 200) return { refused: `import: ${refusal(imported)}`, models: await made() };
      const [print] = await prisma.print.findMany({
        where: { userId: account.id },
        include: { plates: true, files: { where: { role: "LICENSE" } } },
      });
      // The owner's own document and sliced print beside the site's files, the print taking the model's empty prepared
      // slot; then every plate's file gone from the disk, and LICENSE.txt with them.
      for (const [filename, bytes] of [
        ["My notes.txt", Buffer.from(`my notes ${seed}\n`)],
        ["My print.gcode", await contentOf("My print.gcode", seed)],
      ] as const) {
        const added = await request(app)
          .post(`/api/print/${print.id}/files`)
          .set(auth(account))
          .attach("file", bytes, { filename });
        if (added.status !== 200) throw new Error(`${filename}: ${refusal(added)}`);
      }
      for (const lost of [...print.plates, ...print.files]) {
        fs.rmSync(path.join(STORAGE, lost.storagePath), { force: true });
      }
      const started = await request(app).post("/api/prints/repair").set(auth(account)).send({ action: "reimport" });
      if (started.status !== 200) return answer(started);
      const run = await waitForRepair(ctx, account);
      return {
        models: await made(),
        ...(run.last_error ? { refused: `repair: ${run.last_error}` } : {}),
      };
    }

    case "copy": {
      const owner = await register(app, `${seed}-owner`);
      const req = request(app).post("/api/upload").set(auth(owner));
      if ((await filesOf(tree, seed)).length > 1) req.field("mode", "multiplate");
      const uploaded = await attachAll(req, tree, seed, "files");
      if (uploaded.status !== 200) return { refused: `upload: ${refusal(uploaded)}`, models: await made() };
      const id = uploaded.body.prints[0].id;
      const collection = await request(app)
        .post("/api/collections")
        .set(auth(owner))
        .send({ name: `Shared ${seed}`, is_public: true });
      await request(app).post(`/api/collection/${collection.body.id}/items/${id}`).set(auth(owner));
      return answer(await request(app).post(`/api/print/${id}/copy`).set(auth(account)));
    }
  }
}
