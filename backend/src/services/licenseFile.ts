// LICENSE.txt beside a model's files: who made it, where it's from, its licence and what that allows, and the line
// to credit it with. A real file, so it's there in any copy of the folder, over a network share and in the storage
// browser. It's a PrintFile of its own role, so the storage move, deleting and merging take it along like any file;
// only Thingport writes it, from the model's licence, and it's never listed as one of the model's own files.

import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { Prisma, type Author, type Print, type PrintFile } from "@prisma/client";
import { prisma } from "../db";
import { HttpError } from "../utils/fileUtils";
import { createLogger } from "../logger";
import { isMissingError } from "../modelFiles/storageFs";
import { assertLane, withModel, type Lane } from "../modelFiles/lane";
import { abort, beginOp, bytesAfter, commit, move, place, removeWithRows, type Moved } from "../modelFiles/journal";
import { stagingPath } from "../modelFiles/staging";
import { STORAGE } from "../config";
import { buildImportSourceUrl } from "../sources/sourceUrls";
import { licenseOut, providerName, storedLicense, type LicenseOut } from "./licenseService";
import { managedPrintFilePath } from "./printFileService";
import { printFilePathFree, renderPrintFileStoragePath } from "./printService";
import { getLicenseFiles } from "./settingsService";

const log = createLogger("license-file");

import { LICENSE_FILENAME } from "../files/names";

export { LICENSE_FILENAME };

export type LicensedPrint = Pick<
  Print,
  "title" | "name" | "creator" | "sourceProvider" | "sourceExternalId" | "license" | "licenseReadAt"
> & { author?: Pick<Author, "name" | "handle"> | null };

const ACTION_WORDS: Record<string, string> = {
  share: "share the files as they are",
  remix: "change it",
  commercial: "use it commercially, selling prints included",
};

/** Who made it, named as the model page names them. */
function madeBy(print: LicensedPrint): string | null {
  return print.author?.name?.trim() || print.author?.handle?.trim() || print.creator?.trim() || null;
}

function sentence(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** The credit line the licence asks for, or one that's good manners where it doesn't. */
export function creditLine(print: LicensedPrint, license: LicenseOut | null): string {
  const title = print.title?.trim() || print.name;
  const maker = madeBy(print);
  const by = maker ? ` by ${maker}` : "";
  const source = buildImportSourceUrl(print.sourceProvider, print.sourceExternalId);
  const from = source ? ` (${source})` : "";
  const under = license ? ` is licensed under ${license.short}` : "";
  return `"${title}"${by}${from}${under}.`;
}

/** What LICENSE.txt says; null for a model with no licence. */
export function licenseFileText(print: LicensedPrint): string | null {
  const license = licenseOut(print);
  if (!license) return null;
  const stored = storedLicense(print.license);
  const site = providerName(stored?.provider ?? print.sourceProvider);
  const source = buildImportSourceUrl(print.sourceProvider, print.sourceExternalId);
  const lines: string[] = [print.title?.trim() || print.name];
  const maker = madeBy(print);
  if (maker) lines.push(`by ${maker}`);
  if (source) lines.push(`Source: ${source}`);
  lines.push("", `Licence: ${license.name}${license.short !== license.name ? ` (${license.short})` : ""}`);
  if (license.url) lines.push(license.url);

  if (license.family) {
    const not = ["share", "remix", "commercial"].filter((action) => !license.allows.includes(action as never));
    const must = [
      ...(license.requires.credit ? ["credit the creator and link the source"] : []),
      ...(license.requires.same_license && license.allows.includes("remix")
        ? ["share what you make from it under the same licence"]
        : []),
    ];
    lines.push("");
    if (license.allows.length) lines.push(`You may: ${sentence(license.allows.map((a) => ACTION_WORDS[a]))}.`);
    if (must.length) lines.push(`You must: ${sentence(must)}.`);
    if (not.length) lines.push(`You may not: ${sentence(not.map((a) => ACTION_WORDS[a]))}.`);
  }
  // Added to a standard licence by the site or its creator; a site's own licence is its terms.
  const added = license.source === "provider" && site && (license.family === "cc" || license.family === "open");
  if (license.terms) lines.push("", added ? `${site} adds:` : "Terms:", license.terms);
  lines.push("", "Credit line:", creditLine(print, license));

  const day = (print.licenseReadAt ?? new Date()).toISOString().slice(0, 10);
  lines.push(
    "",
    license.source === "user" || !site
      ? `Written by Thingport on ${day} from the licence the model's owner chose.`
      : `Written by Thingport on ${day} from what ${site} lists for this model.`,
    license.url ? "The licence's own text, at the link above, is what applies." : "",
  );
  return `${lines.join("\n").trimEnd()}\n`;
}

/** Writes, rewrites or removes the model's LICENSE.txt to match its licence and the admin setting, in a turn of the
 *  model's lane: a fill and an edit landing together don't both create one. */
export function syncLicenseFile(printId: string): Promise<void> {
  return withModel(printId, "licence", (lane) => syncLicenseFileIn(lane, printId));
}

/** syncLicenseFile, in a turn of the model's lane, which a move of its files takes too: no path read here is one a file
 *  has just left. */
export async function syncLicenseFileIn(lane: Lane, printId: string): Promise<void> {
  assertLane(lane, printId);

  const print = await prisma.print.findUnique({
    where: { id: printId },
    include: { author: { select: { name: true, handle: true } }, files: { where: { role: "LICENSE" } } },
  });
  if (!print) return;
  // The one at LICENSE.txt itself first: a merge brings the other models' along, renamed beside it.
  const [current, ...extra] = print.files.toSorted(
    (a, b) => Number(!isCanonical(a)) - Number(!isCanonical(b)) || a.createdAt.getTime() - b.createdAt.getTime(),
  );
  const text = (await getLicenseFiles()) ? licenseFileText(print) : null;
  for (const file of text ? extra : print.files) await removeLicenseFile(lane, file);
  if (!text) return;

  const body = Buffer.from(text, "utf8");
  if (current) await rewrite(lane, current, body);
  else await create(lane, print, body);
}

const isCanonical = (file: Pick<PrintFile, "storagePath">) => path.basename(file.storagePath) === LICENSE_FILENAME;

async function rewrite(lane: Lane, found: PrintFile, body: Buffer): Promise<void> {
  const file = isCanonical(found) ? found : await backToCanonical(lane, found);
  const destination = managedPrintFilePath(file);
  // Only a file that isn't there reads as none: one that can't be read stays as it is, rather than written over.
  const existing = await fs.readFile(destination).catch((err: unknown) => {
    if (isMissingError(err)) return null;
    throw err;
  });
  const same = existing?.equals(body) ?? false;
  if (!same) await writeAtomically(destination, body);
  // Also when the bytes are already right: a write whose row update failed left the row saying what was there before.
  const sha = crypto.createHash("sha256").update(body).digest("hex");
  const stale = !same || file.size !== body.length || (file.contentSha256 !== null && file.contentSha256 !== sha);
  if (!stale) return;
  await prisma.printFile.update({
    where: { id: file.id },
    data: { size: body.length, contentSha256: null, reuseIno: null, reuseCtimeNs: null },
  });
}

/** A LICENSE.txt numbered aside because another file had the name, moved back once the name is free: a journal move,
 *  so the file and its row change together. One that's gone keeps its row where it is, so the rewrite puts the file
 *  there first and the next sync moves it (Journal 1). */
async function backToCanonical(lane: Lane, file: PrintFile): Promise<PrintFile> {
  const wanted = path.join(path.dirname(file.storagePath), LICENSE_FILENAME);
  if (!(await printFilePathFree(wanted, file.id))) return file;
  const begun = await beginOp(lane, "licence", { printId: file.printId });
  if ("replay" in begun) throw new Error("A licence move has no key to replay");
  const { op } = begun;
  let moved: Moved;
  try {
    const found = await move(op, managedPrintFilePath(file), managedPrintFilePath({ storagePath: wanted }));
    if (found === "missing") {
      await abort(op);
      return file;
    }
    moved = found;
  } catch (err) {
    await abort(op);
    throw err;
  }
  // Written to as it moved: what was known of its old bytes isn't kept.
  const bytes = moved.rewritten ? { ...bytesAfter(moved, file), reuseIno: null, reuseCtimeNs: null } : {};
  return commit(op, (tx) => tx.printFile.update({ where: { id: file.id }, data: { storagePath: wanted, ...bytes } }), {
    reread: () => prisma.printFile.findUniqueOrThrow({ where: { id: file.id } }),
  });
}

/** Written in staging and placed by the journal, its row committed with it (Journal 1). */
async function create(lane: Lane, print: Print, body: Buffer): Promise<void> {
  const storagePath = await renderPrintFileStoragePath(print, LICENSE_FILENAME);
  const staged = await stagingPath("license");
  try {
    await fs.writeFile(staged, body, { flag: "wx" });
    const begun = await beginOp(lane, "licence", { printId: print.id });
    if ("replay" in begun) throw new Error("A licence file has no key to replay");
    const { op } = begun;
    let placed: string;
    try {
      placed = await place(op, staged, [path.join(STORAGE, storagePath)]);
    } catch (err) {
      await abort(op);
      throw err;
    }
    const at = path.relative(STORAGE, placed);
    await commit(
      op,
      (tx) =>
        tx.printFile.create({
          data: {
            printId: print.id,
            role: "LICENSE",
            filename: LICENSE_FILENAME,
            mime: "text/plain",
            size: body.length,
            storagePath: at,
          },
        }),
      { reread: async () => undefined },
    );
  } catch (err) {
    // Another file took the path in the meantime: the next change writes it.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return;
    if (err instanceof HttpError && err.status === 409) return;
    throw err;
  } finally {
    await fs.rm(staged, { force: true }).catch(() => undefined);
  }
}

async function writeAtomically(destination: string, body: Buffer): Promise<void> {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const temp = `${destination}.${process.pid}.tmp`;
  try {
    await fs.writeFile(temp, body);
    await fs.rename(temp, destination);
  } catch (err) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw err;
  }
}

/** Its row first, in the removal's commit, then the file (Journal 5): a commit that fails leaves both for the next sync,
 *  and a file that won't go stays journalled for the next start. */
async function removeLicenseFile(lane: Lane, file: PrintFile): Promise<void> {
  await removeWithRows(lane, file.printId, "licence", [managedPrintFilePath(file)], (tx) =>
    tx.printFile.deleteMany({ where: { id: file.id } }),
  );
}

/** After an author's name or handle changes, or models are linked to it: LICENSE.txt names it, whoever's models they
 *  are. */
export async function syncAuthorLicenseFiles(authorId: string): Promise<void> {
  const prints = await prisma.print.findMany({
    where: { authorId, OR: [{ license: { not: Prisma.DbNull } }, { files: { some: { role: "LICENSE" } } }] },
    select: { id: true },
  });
  for (const { id } of prints) {
    await syncLicenseFile(id).catch((err) => log.warn("couldn't sync LICENSE.txt", { print: id, err }));
  }
}

let sweeping: Promise<void> | null = null;
let waiting: Promise<void> | null = null;

/** After the admin setting is saved: writes LICENSE.txt for every model with a licence, or removes them all. Local
 *  files only; nothing is asked of any site. Never rejects: it runs in the background. One runs at a time, and at most
 *  one waits, as a sweep that starts after a save covers it. */
export function syncAllLicenseFiles(): Promise<void> {
  if (sweeping) {
    waiting ??= sweeping.then(() => {
      waiting = null;
      return syncAllLicenseFiles();
    });
    return waiting;
  }
  sweeping = sweep().finally(() => {
    sweeping = null;
  });
  return sweeping;
}

async function sweep(): Promise<void> {
  try {
    const prints = await prisma.print.findMany({
      where: { OR: [{ license: { not: Prisma.DbNull } }, { files: { some: { role: "LICENSE" } } }] },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    for (const { id } of prints) {
      await syncLicenseFile(id).catch((err) => log.warn("couldn't sync LICENSE.txt", { print: id, err }));
    }
  } catch (err) {
    log.warn("couldn't bring LICENSE.txt files in line", { err });
  }
}
