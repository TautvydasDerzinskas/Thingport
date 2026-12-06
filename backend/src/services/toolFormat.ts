// The format of a tool: its metadata, script and HTML, its labels, and for one from the repository the models it
// brings. Kept apart from the service so scripts/validateTools.ts can check the repository's tools folder without a
// database.

import path from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { HttpError } from "../utils/fileUtils";
import {
  describeIssues,
  HOST,
  iconAddress,
  LANGUAGE,
  localeSchema,
  localesSchema,
  localeFile,
  LOCALE_MAX_BYTES,
  LOCALES_MAX_BYTES,
  SCREENSHOT_EXTS,
  SCREENSHOT_MAX_BYTES,
  screenshotSchema,
  SLUG,
  strayLabels,
  validateCode,
  validateLocale,
  webAddress,
  type Locale,
  type Locales,
} from "./customWidgetFormat";

export { SLUG, validateCode };

// A model's key: how the tool finds it among its collection's models (`thingport.tool.models`).
const KEY = /^[a-z0-9][a-z0-9-]{0,59}$/;
// A file beside tool.json, in it or a folder under it: no "..", no absolute path, no hidden files.
const FILE = /^[A-Za-z0-9_][A-Za-z0-9_. -]*(\/[A-Za-z0-9_][A-Za-z0-9_. -]*)*$/;
export const TOOL_MODEL_EXTS = new Set([".stl", ".3mf", ".step", ".stp", ".obj"]);
// A tool's screenshots and labels are the same thing a shared widget's are, and are checked by the same schemas;
// these names stay so the tool code and its tests read as they did.
export const TOOL_SCREENSHOT_EXTS = SCREENSHOT_EXTS;
export const TOOL_SCREENSHOT_MAX_BYTES = SCREENSHOT_MAX_BYTES;
export const TOOL_LOCALE_MAX_BYTES = LOCALE_MAX_BYTES;
export const TOOL_LOCALES_MAX_BYTES = LOCALES_MAX_BYTES;
export const TOOL_FILE_MAX_BYTES = 50 * 1024 * 1024;
export const TOOL_FILES_MAX_BYTES = 250 * 1024 * 1024;

// An SVG written into the metadata, as a tool's build puts its icon.svg there: it's installed with the tool, so it
// shows with no request to anywhere.
const SVG_DATA = /^data:image\/svg\+xml(;charset=utf-8)?(;base64)?,/i;
const toolIcon = z.union([
  iconAddress,
  z.string().trim().max(20_000, "An inline SVG icon is at most 20,000 characters").regex(SVG_DATA, "Not an icon"),
]);
// A one-colour SVG that Thingport tints like its own icons: only its shape counts, so its colours don't matter.
const toolSymbol = z
  .string()
  .trim()
  .max(20_000, "An inline SVG symbol is at most 20,000 characters")
  .regex(SVG_DATA, "An SVG as a data: URL");

const modelFile = z
  .string()
  .trim()
  .max(200)
  .regex(FILE, "Not a file beside tool.json")
  .refine((file) => !file.split("/").includes(".."), "Not a file beside tool.json")
  .refine(
    (file) => TOOL_MODEL_EXTS.has(path.extname(file).toLowerCase()),
    "Not a 3D model file (.stl, .3mf, .step, .obj)",
  );

export { LANGUAGE };

/** One language's labels, and every language, as the widget format defines them: a tool's are the same shape. */
export const toolLocaleSchema = localeSchema;
export const toolLocalesSchema = localesSchema;
export type ToolLocale = Locale;
export type ToolLocales = Locales;
export const validateToolLocale = validateLocale;
export { strayLabels };

const toolModelSchema = z
  .object({
    key: z.string().trim().regex(KEY, "1-60 lowercase letters, digits and dashes"),
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).optional(),
    tags: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
    /** Its plates, in order, from the tool's folder: for files the tool's licence lets the repository carry. */
    files: z.array(modelFile).min(1).max(20).optional(),
    /** Or a model page Thingport imports from (any link + Add > Import takes), fetched when an admin installs the
     *  tool, as that admin: for a design whose licence lets people download it but not pass copies on. */
    source: webAddress.optional(),
  })
  .refine((model) => Boolean(model.files) !== Boolean(model.source), "A model has either files or a source");
export type ToolModelSpec = z.infer<typeof toolModelSchema>;

const collectionSchema = z
  .object({
    /** The collection's name in every user's library. */
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(2000).optional(),
    models: z.array(toolModelSchema).min(1).max(300),
  })
  .refine((collection) => new Set(collection.models.map((m) => m.key)).size === collection.models.length, {
    message: "Two models share a key",
  });

// A command's id, which `thingport.context.command` hands the tool back.
const COMMAND_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
// A file type as the end of a file's name, without the dot: "stl", "gcode.3mf".
const FILE_TYPE = /^[a-z0-9]+(\.[a-z0-9]+)*$/;

/**
 * An action contributed by a tool to a model page or a grid's selection toolbar. Its title translates through
 * the tool's labels, as `commands.<id>`.
 */
const toolCommandSchema = z
  .object({
    id: z.string().trim().regex(COMMAND_ID, "1-40 lowercase letters, digits and dashes"),
    title: z.string().trim().min(1).max(60),
    /** The model, the file picked on its page, or the models selected in a grid. */
    on: z.enum(["model", "file", "selection"]).default("model"),
    /** The file types a "file" command takes; any when left out. */
    fileTypes: z
      .array(z.string().trim().toLowerCase().regex(FILE_TYPE, 'A file type without the dot, e.g. "stl"'))
      .min(1)
      .max(20)
      .optional(),
    /** False for one the tool's `run` export does without opening its window. */
    window: z.boolean().default(true),
    /** Its menu item's symbol, and its button's when it's the tool's only selection command. */
    symbol: toolSymbol.optional(),
  })
  .refine((command) => !command.fileTypes || command.on === "file", {
    message: 'fileTypes is for a command with on: "file"',
  });
export type ToolCommand = z.infer<typeof toolCommandSchema>;

/**
 * The shelves the Tools page sorts tools onto. A small fixed set, so that one Thingport's shelves read like
 * another's and a tool from the repository lands somewhere sensible without anyone filing it.
 */
export const TOOL_CATEGORIES = ["generators", "planners", "calculators", "files", "library", "other"] as const;
export type ToolCategory = (typeof TOOL_CATEGORIES)[number];

export const toolManifestSchema = z.object({
  name: z.string().trim().min(1).max(40),
  description: z.string().trim().max(300).default(""),
  /** As a widget's: an image address, `builtin:<group>/<name>` or `/api/icons/<file>`; or an SVG as a data URL. */
  iconUrl: toolIcon.optional(),
  /** Its commands' symbol in a grid's selection toolbar, where they sit among Thingport's own icons. */
  symbol: toolSymbol.optional(),
  version: z.string().trim().max(20).default("1.0.0"),
  author: z.string().trim().max(60).optional(),
  authorUrl: webAddress.optional(),
  /** The window it opens in, in pixels; a smaller screen gets what fits. */
  window: z
    .object({ width: z.number().int().min(320).max(1920), height: z.number().int().min(240).max(1200) })
    .default({ width: 960, height: 640 }),
  /** The hosts its `thingport.fetch` may reach through the server. */
  hosts: z.array(z.string().trim().toLowerCase().regex(HOST, "Not a host name")).max(20).default([]),
  /** Which shelf it belongs on, where the user hasn't moved it themselves. */
  category: z.enum(TOOL_CATEGORIES).optional(),
  /** Pictures of it at work, for an admin to look at before installing it. */
  screenshots: z.array(screenshotSchema).max(8).default([]),
  /**
   * The languages it has labels for, as `locales/<code>.json` beside tool.json. Thingport reads the one matching
   * the user's language and hands the tool `t()`; "en" is the fallback, so a tool with labels wants one.
   */
  locales: z.array(z.string().trim().regex(LANGUAGE, "Not a language code")).max(40).default([]),
  /** The models it needs, kept in a collection of their own in every user's library that can use tools: only a
   *  repository tool brings them, as its files are what the review reads. */
  collection: collectionSchema.optional(),
  /** Actions for the model page and the grid selection toolbar. */
  commands: z
    .array(toolCommandSchema)
    .max(10)
    .default([])
    .refine((commands) => new Set(commands.map((command) => command.id)).size === commands.length, {
      message: "Two commands share an id",
    }),
  /**
   * Parts of every model's page the tool draws itself, each into an element of its own with the `thingport` its window
   * gets: `info`, in the info box beside the picture; `tab`, a tab of the description box titled `tab.title`;
   * `image`, the top right corner of the model's picture. Each is drawn by the script's export of that name:
   * `modelInfo`, `modelTab`, `modelImage`.
   */
  modelPage: z
    .object({
      info: z.boolean().default(false),
      tab: z.object({ title: z.string().trim().min(1).max(40) }).optional(),
      image: z.boolean().default(false),
    })
    .optional(),
  /**
   * What its users may do with each other's `thingport.shared` entries, in a repository tool only: `helpers` offers
   * each user the choice to let the people their entries reach change them too; `lendModels` lets an entry open the
   * writer's own model to the people it reaches, while social features are on.
   */
  shared: z
    .object({
      helpers: z.boolean().default(false),
      lendModels: z.boolean().default(false),
    })
    .optional(),
});
export type ToolManifest = z.infer<typeof toolManifestSchema>;

/** Metadata as JSON or YAML. */
export function parseToolManifest(text: string): ToolManifest {
  let raw: unknown;
  try {
    raw = text.trim().startsWith("{") ? JSON.parse(text) : parseYaml(text);
  } catch (err) {
    throw new HttpError(400, `The metadata isn't valid JSON or YAML: ${err instanceof Error ? err.message : err}`);
  }
  return validateToolManifest(raw);
}

export function validateToolManifest(raw: unknown): ToolManifest {
  const parsed = toolManifestSchema.safeParse(raw);
  if (!parsed.success) throw new HttpError(400, `The metadata isn't right: ${describeIssues(parsed.error)}`);
  return parsed.data;
}

/** Where a language's labels live in the tool's folder. */
export const toolLocaleFile = localeFile;

/** Every file its models name, once. */
export function toolModelFiles(manifest: ToolManifest): string[] {
  return [...new Set(manifest.collection?.models.flatMap((model) => model.files ?? []) ?? [])];
}
