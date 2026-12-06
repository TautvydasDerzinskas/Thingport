// What a tool keeps for a user that the tool's other users may read, such as a print queue the household shares.
// Each entry is its writer's to change, and who reads it follows the writer's audience: everyone who can use the tool,
// or only the people they picked. Where the tool allows helpers, a writer may let those people change their entries
// too, never remove them. An entry may be about a model, so that model's page shows it, and so do everyone else's
// copies of the model, recognised by their first original or the page they were imported from; where the tool lends
// models, an entry can also open the writer's own model to the people it reaches (toolLending.ts).

import { Prisma } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { UserCardOut } from "../dto";
import { prisma } from "../db";
import { HttpError } from "../utils/fileUtils";
import { createNotification } from "./notificationService";
import { getSocialSettings } from "./settingsService";
import { readablePrintWhere, userCards } from "./socialService";
import { sharedRulesOf } from "./toolLending";
import { matchingSharedPreviews } from "./toolSharedPreviews";
import {
  assertToolDataKey,
  localesOf,
  lockToolStorage,
  toolUsers,
  usableTool,
  writeToolData,
  type ToolUser,
} from "./toolsService";

const SHARED_VALUE_MAX_BYTES = 256 * 1024;
const SHARED_MAX_BYTES = 5 * 1024 * 1024;
const SHARED_MAX_KEYS = 5000;
const LIST_MAX = 5000;
const AUDIENCE_MAX = 100;
// Each statement sees what's committed, so what's counted after the lock is all of it, whatever the default.
const COUNTED_AFTER_LOCK = { isolationLevel: "ReadCommitted" } as const;

export const sharedSetSchema = z.object({
  value: z.unknown(),
  /** The model it's about: one the writer can read. */
  model: z.string().min(1).max(100).nullable().optional(),
  /** Whether it opens that model to the people it reaches, where the tool lends models and it's the writer's own. */
  lend: z.boolean().optional(),
});

const entrySchema = z.object({
  key: z.string(),
  store: z.enum(["storage", "shared"]),
  value: z.unknown(),
});

/** A notification for the entry's writer when a helper changes it: words from the tool's labels, `who` added here. */
const notifySchema = z.object({
  key: z.string().regex(/^[\w.-]{1,100}$/),
  values: z.record(z.string().regex(/^\w{1,40}$/), z.union([z.string().max(200), z.number()])).optional(),
  tone: z.enum(["info", "success", "warning", "error"]).optional(),
});

export const replaceEntrySchema = z.object({
  /** With `lend` as read: compared too where given, and always for someone else's entry (false when left out). */
  previous: entrySchema.extend({ lend: z.boolean().optional() }),
  next: entrySchema.extend({ model: sharedSetSchema.shape.model, lend: sharedSetSchema.shape.lend }).nullable(),
  /** Whose shared entry it is, when not the caller's: one who lets the caller help. */
  owner: z.string().min(1).max(100).optional(),
  notify: notifySchema.optional(),
});

export const audienceSchema = z.object({
  everyone: z.boolean(),
  userIds: z.array(z.string().min(1)).max(AUDIENCE_MAX).default([]),
  /** Whether those people may change the user's entries too, where the tool allows helpers; left as it is when out. */
  helpers: z.boolean().optional(),
});

type ModelKeys = { originKey: string; sourceKey: string | null };
/** The model an entry is about as it's kept: an entry saved before keys were kept may have no origin key. */
type StoredModel = { id: string; originKey: string | null; sourceKey: string | null };

/** How a model is known in anyone's library: its first original, and the page it was imported from. */
export function modelKeysOf(print: {
  id: string;
  originalId: string | null;
  sourceProvider: string | null;
  sourceExternalId: string | null;
}): ModelKeys {
  return {
    originKey: `orig:${print.originalId ?? print.id}`,
    sourceKey:
      print.sourceProvider && print.sourceExternalId ? `src:${print.sourceProvider}:${print.sourceExternalId}` : null,
  };
}

/** Entries about the same model, by either key. */
const sameModel = (keys: ModelKeys): Prisma.ToolSharedDataWhereInput => ({
  OR: [{ originKey: keys.originKey }, ...(keys.sourceKey ? [{ sourceKey: keys.sourceKey }] : [])],
});

/** A model the user may read: theirs, or one shared with them. */
async function readableModel(user: ToolUser, printId: string): Promise<ModelKeys & { id: string }> {
  const print = await prisma.print.findFirst({
    where: { AND: [{ id: printId }, await readablePrintWhere(user.id)] },
    select: { id: true, originalId: true, sourceProvider: true, sourceExternalId: true },
  });
  if (!print) throw new HttpError(404, "No such model");
  return { id: print.id, ...modelKeysOf(print) };
}

/**
 * Leaves out the entries of the writers in these tools who keep theirs from `readerId` (those whose audience leaves
 * them out), in the query itself, so their entries don't use up the rows a read takes.
 */
async function visibleTo(
  db: Prisma.TransactionClient,
  toolIds: string[],
  readerId: string,
): Promise<Prisma.ToolSharedDataWhereInput> {
  const hidden = await db.toolAudience.findMany({
    where: { toolId: { in: toolIds }, userId: { not: readerId }, NOT: { userIds: { has: readerId } } },
    select: { toolId: true, userId: true },
  });
  return hidden.length ? { NOT: hidden.map(({ toolId, userId }) => ({ toolId, userId })) } : {};
}

/** Which of these writers let the people their entries reach change them, in a tool that allows helpers. */
async function helpingWriters(db: Prisma.TransactionClient, toolId: string, writerIds: string[]): Promise<Set<string>> {
  if (!writerIds.length) return new Set();
  const rows = await db.toolHelpers.findMany({
    where: { toolId, userId: { in: [...new Set(writerIds)] } },
    select: { userId: true },
  });
  return new Set(rows.map((row) => row.userId));
}

/** Whether `ownerId` lets `helperId` change their entries in the tool: they allow helpers, and theirs reach them. */
async function letsHelp(db: Prisma.TransactionClient, toolId: string, ownerId: string, helperId: string) {
  const [helping, audience] = await Promise.all([
    db.toolHelpers.findUnique({ where: { toolId_userId: { toolId, userId: ownerId } }, select: { userId: true } }),
    db.toolAudience.findUnique({ where: { toolId_userId: { toolId, userId: ownerId } }, select: { userIds: true } }),
  ]);
  return Boolean(helping) && (!audience || audience.userIds.includes(helperId));
}

export type SharedEntryOut = {
  key: string;
  value: unknown;
  /** Who wrote it. */
  user: UserCardOut | null;
  mine: boolean;
  /** Whether the reader may change it: their own, or one whose writer lets them help. */
  editable: boolean;
  /** The model it's about, as its writer has it. */
  model_id: string | null;
  /** Whether it lends that model to the people it reaches. */
  lend: boolean;
  preview_match?: boolean;
  updated_at: string;
  /** Where it is in the order, for reading the entries after it. */
  cursor: string;
};

const cursorOf = (row: { updatedAt: Date; id: string }) =>
  Buffer.from(`${row.updatedAt.toISOString()}|${row.id}`).toString("base64url");

/** The entries after an entry's `cursor`, in the order a read gives them: older, or as old with a smaller id. */
function afterCursor(cursor: string): Prisma.ToolSharedDataWhereInput {
  const [at, id] = Buffer.from(cursor, "base64url").toString().split("|");
  const updatedAt = new Date(at ?? "");
  if (!id || Number.isNaN(updatedAt.getTime())) throw new HttpError(400, "That isn't a cursor a read gave");
  return { OR: [{ updatedAt: { lt: updatedAt } }, { updatedAt, id: { lt: id } }] };
}

/** The entries the user may read, newest first: their own and everyone else's that reach them, 5,000 a read; `before`,
 *  the last one's `cursor`, reads the next ones. */
export async function listSharedData(
  user: ToolUser,
  toolId: string,
  options: { prefix?: string; model?: string; before?: string; preview?: string },
): Promise<SharedEntryOut[]> {
  const tool = await usableTool(user, toolId);
  const keys = options.model ? await readableModel(user, options.model) : null;
  const rules = sharedRulesOf(tool);
  // Who keeps theirs from the user, who lets them help, and the entries, read in one snapshot: an entry written just
  // after its writer narrowed whom theirs reach is never read under what reached the user before.
  const { rows, helping } = await prisma.$transaction(
    async (tx) => {
      const found = await tx.toolSharedData.findMany({
        where: {
          AND: [
            { toolId: tool.id },
            options.prefix ? { key: { startsWith: options.prefix } } : {},
            keys ? sameModel(keys) : {},
            options.before ? afterCursor(options.before) : {},
            await visibleTo(tx, [tool.id], user.id),
          ],
        },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: LIST_MAX,
      });
      const others = found.flatMap((row) => (row.userId === user.id ? [] : [row.userId]));
      return {
        rows: found,
        helping: rules.helpers ? await helpingWriters(tx, tool.id, others) : new Set<string>(),
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
  const [cards, matches] = await Promise.all([
    userCards(rows.map((row) => row.userId)),
    keys && options.prefix !== undefined && options.preview
      ? matchingSharedPreviews(keys.id, options.preview, options.prefix, rows)
      : null,
  ]);
  return rows.map((row, index) => {
    const entry: SharedEntryOut = {
      key: row.key,
      value: row.value,
      user: cards.get(row.userId) ?? null,
      mine: row.userId === user.id,
      // Read with the entries, so they reach the user: a writer who lets helpers lets the people theirs reach.
      editable: row.userId === user.id || helping.has(row.userId),
      model_id: row.printId,
      lend: row.lends,
      updated_at: row.updatedAt.toISOString(),
      cursor: cursorOf(row),
    };
    if (matches) entry.preview_match = matches[index];
    return entry;
  });
}

/** Keeps one of the user's entries, replacing what was under the key. */
export async function setSharedData(
  user: ToolUser,
  toolId: string,
  key: string,
  input: z.infer<typeof sharedSetSchema>,
): Promise<void> {
  assertToolDataKey(key);
  if (input.value === undefined) throw new HttpError(400, "There's no value to keep");
  const tool = await usableTool(user, toolId);
  const model = input.model ? await readableModel(user, input.model) : null;
  const where = { toolId: tool.id, userId: user.id };
  const lends = Boolean(input.lend && model) && sharedRulesOf(tool).lendModels;
  await prisma.$transaction(async (tx) => {
    await lockSharedStorage(tx, where);
    await writeSharedData(tx, where, key, input.value, model, lends);
  }, COUNTED_AFTER_LOCK);
}

async function lockSharedStorage(tx: Prisma.TransactionClient, where: { toolId: string; userId: string }) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('tool-shared'), hashtext(${`${where.toolId}:${where.userId}`}))`;
}

async function writeSharedData(
  tx: Prisma.TransactionClient,
  where: { toolId: string; userId: string },
  key: string,
  value: unknown,
  model: StoredModel | null,
  lends = false,
  /** Whether a helper writes it: the space is still the writer's, so the refusal says whose. */
  byHelper = false,
) {
  const size = Buffer.byteLength(JSON.stringify(value));
  if (size > SHARED_VALUE_MAX_BYTES) throw new HttpError(413, "A shared value is at most 256 KB as JSON");
  const data = {
    value: value as Prisma.InputJsonValue,
    size,
    printId: model?.id ?? null,
    originKey: model?.originKey ?? null,
    sourceKey: model?.sourceKey ?? null,
    lends: lends && Boolean(model),
  };
  const used = await tx.toolSharedData.aggregate({ where: { ...where, key: { not: key } }, _sum: { size: true } });
  const count = await tx.toolSharedData.count({ where: { ...where, key: { not: key } } });
  const current = await tx.toolSharedData.findUnique({
    where: { toolId_userId_key: { ...where, key } },
    select: { id: true },
  });
  if ((used._sum.size ?? 0) + size > SHARED_MAX_BYTES)
    throw new HttpError(
      413,
      byHelper
        ? "Their entries in this tool already fill the 5 MB it shares for them"
        : "This tool shares 5 MB at most for you; delete something first",
    );
  if (!current && count >= SHARED_MAX_KEYS)
    throw new HttpError(413, `This tool shares ${SHARED_MAX_KEYS} entries at most for you`);
  await tx.toolSharedData.upsert({
    where: { toolId_userId_key: { ...where, key } },
    create: { ...where, key, ...data },
    update: data,
  });
}

/** Updates, moves, or deletes an entry only if it still matches the caller's read; someone else's, as their helper. */
export async function replaceToolEntry(
  user: ToolUser,
  toolId: string,
  { previous, next, owner, notify }: z.infer<typeof replaceEntrySchema>,
): Promise<boolean> {
  assertToolDataKey(previous.key);
  if (next) assertToolDataKey(next.key);
  if (previous.value === undefined || (next && next.value === undefined))
    throw new HttpError(400, "The entry values are required");
  const tool = await usableTool(user, toolId);
  if (owner && owner !== user.id) return replaceAsHelper(user, tool, owner, { previous, next, notify });
  const model = next?.store === "shared" && next.model ? await readableModel(user, next.model) : null;
  const lends = Boolean(next?.lend && model) && sharedRulesOf(tool).lendModels;
  const where = { toolId: tool.id, userId: user.id };
  return prisma.$transaction(async (tx) => {
    // Take the locks in the same order for moves in either direction.
    if (previous.store === "storage" || next?.store === "storage") await lockToolStorage(tx, where);
    if (previous.store === "shared" || next?.store === "shared") await lockSharedStorage(tx, where);
    const read = async (entry: { key: string; store: "storage" | "shared" }) => {
      const at = { toolId_userId_key: { ...where, key: entry.key } };
      if (entry.store === "storage") return tx.toolData.findUnique({ where: at, select: { value: true } });
      return tx.toolSharedData.findUnique({ where: at, select: { value: true, lends: true } });
    };
    const current = await read(previous);
    if (!current || !isDeepStrictEqual(current.value, previous.value)) return false;
    // Lending is compared where the tool says what it read, as a tool written before it doesn't.
    if (previous.lend !== undefined && "lends" in current && current.lends !== previous.lend) return false;
    if (!next || previous.store !== next.store || previous.key !== next.key) {
      if (next && (await read(next))) return false;
      const source = { ...where, key: previous.key };
      if (previous.store === "storage") await tx.toolData.deleteMany({ where: source });
      else await tx.toolSharedData.deleteMany({ where: source });
    }
    if (next?.store === "storage") await writeToolData(tx, where, next.key, next.value);
    if (next?.store === "shared") await writeSharedData(tx, where, next.key, next.value, model, lends);
    return true;
  }, COUNTED_AFTER_LOCK);
}

type UsableTool = Awaited<ReturnType<typeof usableTool>>;

/**
 * A helper's change to someone else's shared entry: its value and whether it lends, compared with what they read; never
 * a removal, a move or another model, and counted against the writer's space, not the helper's. The writer is told when
 * the tool asks, in the same transaction, so a change that isn't kept tells nobody.
 */
async function replaceAsHelper(
  user: ToolUser,
  tool: UsableTool,
  ownerId: string,
  { previous, next, notify }: Omit<z.infer<typeof replaceEntrySchema>, "owner">,
): Promise<boolean> {
  const rules = sharedRulesOf(tool);
  if (!rules.helpers) throw new HttpError(403, "This tool doesn't let people change each other's entries");
  if (previous.store !== "shared" || next?.store !== "shared" || next.key !== previous.key)
    throw new HttpError(400, "Someone else's entry can only be given a new value, under the same key");
  const where = { toolId: tool.id, userId: ownerId };
  return prisma.$transaction(async (tx) => {
    await lockSharedStorage(tx, where);
    if (!(await letsHelp(tx, tool.id, ownerId, user.id)))
      throw new HttpError(403, "They don't let you change their entries in this tool");
    const current = await tx.toolSharedData.findUnique({
      where: { toolId_userId_key: { ...where, key: previous.key } },
    });
    // Its lending is part of what the helper read: a writer who stopped it meanwhile isn't overruled.
    if (!current || !isDeepStrictEqual(current.value, previous.value) || current.lends !== Boolean(previous.lend))
      return false;
    if (next.model && next.model !== current.printId)
      throw new HttpError(400, "Someone else's entry stays about the model they gave it");
    const model = current.printId
      ? { id: current.printId, originKey: current.originKey, sourceKey: current.sourceKey }
      : null;
    await writeSharedData(tx, where, previous.key, next.value, model, Boolean(next.lend) && rules.lendModels, true);
    if (notify) await notifyWriter(tx, tool, user, ownerId, notify, current.printId);
    return true;
  }, COUNTED_AFTER_LOCK);
}

/** The writer's notification about a helper's change, in the tool's words: the English title kept for anything that
 *  reads it, and the key and values for the app to show in the writer's language. */
async function notifyWriter(
  tx: Prisma.TransactionClient,
  tool: UsableTool,
  helper: ToolUser,
  ownerId: string,
  notify: NonNullable<z.infer<typeof replaceEntrySchema>["notify"]>,
  printId: string | null,
) {
  const who = (await userCards([helper.id], tx)).get(helper.id)?.display_name ?? "";
  // Ours last, so a value the tool sent can't stand in for who did it; and how it went is `tone` alone, as the app
  // colours the icon from it.
  const values: Record<string, string | number> = {
    ...Object.fromEntries(Object.entries(notify.values ?? {}).filter(([name]) => name !== "tone")),
    who,
    toolId: tool.id,
    toolKey: notify.key,
    ...(notify.tone ? { tone: notify.tone } : {}),
  };
  // The tool's own English label, never a name every object has, such as "constructor"; its plural form for a count,
  // as the app picks it, so the title kept for when the tool is gone says the same.
  const labels = localesOf(tool).en ?? {};
  const own = (name: string) => {
    const label: unknown = Object.hasOwn(labels, name) ? labels[name] : undefined;
    return typeof label === "string" ? label : undefined;
  };
  const count = typeof values.count === "number" ? values.count : null;
  const plural =
    count === null
      ? undefined
      : (own(`${notify.key}.${new Intl.PluralRules("en").select(count)}`) ?? own(`${notify.key}.other`));
  const english = plural ?? own(notify.key) ?? notify.key;
  const title = english.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : whole,
  );
  const query = new URLSearchParams({ open: tool.id, ...(printId ? { model: printId } : {}) });
  await createNotification(
    ownerId,
    { type: "tool", title, message: { key: "tool", values }, internalPath: `/tools?${query}` },
    tx,
  );
}

export async function deleteSharedData(user: ToolUser, toolId: string, key: string): Promise<void> {
  assertToolDataKey(key);
  const tool = await usableTool(user, toolId);
  const where = { toolId: tool.id, userId: user.id };
  await prisma.$transaction(async (tx) => {
    await lockSharedStorage(tx, where);
    await tx.toolSharedData.deleteMany({ where: { ...where, key } });
  });
}

export type AudienceOut = {
  everyone: boolean;
  people: UserCardOut[];
  /** Whether they may change the user's entries too; null where the tool doesn't allow helpers. */
  helpers: boolean | null;
  /** Whether the tool can open the user's models to them: it lends models and social features are on. Leaves `helpers`
   *  out, which with helpers allowed must be true as well, so the sharing dialog can say what allowing them would do. */
  lends_models: boolean;
};

/** Whom the user's entries in the tool reach, and whether those people may help. */
export async function getAudience(user: ToolUser, toolId: string): Promise<AudienceOut> {
  const tool = await usableTool(user, toolId);
  const rules = sharedRulesOf(tool);
  const key = { toolId_userId: { toolId: tool.id, userId: user.id } };
  // Both settings from one snapshot, so a save between the two reads can't pair the old one with the new.
  const [[row, helping], social] = await Promise.all([
    prisma.$transaction(
      (tx) =>
        Promise.all([
          tx.toolAudience.findUnique({ where: key }),
          rules.helpers ? tx.toolHelpers.findUnique({ where: key, select: { userId: true } }) : null,
        ]),
      { isolationLevel: "RepeatableRead" },
    ),
    rules.lendModels ? getSocialSettings() : null,
  ]);
  const helpers = rules.helpers ? Boolean(helping) : null;
  const lends_models = Boolean(social?.enabled);
  if (!row) return { everyone: true, people: [], helpers, lends_models };
  const cards = await userCards(row.userIds);
  return { everyone: false, people: row.userIds.flatMap((id) => cards.get(id) ?? []), helpers, lends_models };
}

/** Everyone who can use the tool, or only these people, who must be able to. */
export async function setAudience(
  user: ToolUser,
  toolId: string,
  input: z.infer<typeof audienceSchema>,
): Promise<AudienceOut> {
  const tool = await usableTool(user, toolId);
  const key = { toolId: tool.id, userId: user.id };
  // The people picked are checked before anything is written, so a refused save changes nothing.
  let userIds: string[] | null = null;
  if (!input.everyone) {
    const users = new Set(await toolUsers());
    userIds = [...new Set(input.userIds)].filter((id) => id !== user.id);
    if (userIds.some((id) => !users.has(id))) throw new HttpError(400, "Someone picked can't use tools");
  }
  const helpers = sharedRulesOf(tool).helpers ? input.helpers : undefined;
  // Under the lock a helper's change takes, so it reads both settings from before the save or both from after.
  await prisma.$transaction(async (tx) => {
    await lockSharedStorage(tx, key);
    if (helpers === true) await tx.toolHelpers.upsert({ where: { toolId_userId: key }, create: key, update: {} });
    else if (helpers === false) await tx.toolHelpers.deleteMany({ where: key });
    if (userIds) {
      await tx.toolAudience.upsert({
        where: { toolId_userId: key },
        create: { ...key, userIds },
        update: { userIds },
      });
    } else await tx.toolAudience.deleteMany({ where: key });
  });
  return getAudience(user, toolId);
}

/** People the user may share the tool's entries with: the others who can use tools, by name. */
export async function shareablePeople(user: ToolUser, toolId: string, query: string): Promise<UserCardOut[]> {
  await usableTool(user, toolId);
  const ids = (await toolUsers()).filter((id) => id !== user.id);
  const found = await prisma.user.findMany({
    where: {
      id: { in: ids },
      // Any part of a name, or a whole email, as finding people does elsewhere; the email isn't sent back.
      ...(query.trim()
        ? {
            OR: [
              { displayName: { contains: query.trim(), mode: "insensitive" as const } },
              { email: { equals: query.trim(), mode: "insensitive" as const } },
            ],
          }
        : {}),
    },
    select: { id: true },
    orderBy: { displayName: "asc" },
    take: 20,
  });
  const cards = await userCards(found.map((row) => row.id));
  return found.flatMap((row) => cards.get(row.id) ?? []);
}
