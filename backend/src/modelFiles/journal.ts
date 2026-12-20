// Files first, rows last, one row decides (docs/STORAGE_DEVELOPMENT.md, Journal 1 to 9). Each operation that places or
// removes a model's files has one ModelOperation row. Before storage changes, the row lists every place the operation
// may put a file and every file it will remove. Then the files are placed, and one transaction writes the operation's
// rows and flips its status: that status, not a guess, says what a crash or a lost answer left behind.

import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { createLogger } from "../logger";
import { HttpError } from "../utils/fileUtils";
import { checkpoint } from "./checkpoints";
import { claim } from "./claim";
import { assertLane, raiseRevision, settleBeforeTurns, type Lane } from "./lane";
import { BOOT_ID } from "./staging";
import {
  copyOpened,
  entryState,
  fileState,
  listFolder,
  makeFolder,
  openStored,
  pruneEmptyFolders,
  removeFile,
  renameEntry,
  sameEntry,
  sameIdentity,
  syncEntry,
  type FileState,
} from "./storageFs";
import { STORAGE } from "../config";

const log = createLogger("journal");

/** A file as it was staged or found: a rename keeps both, a remount changes neither (Journal 8). */
/** `ctimeNs`, where it's given, is the file's change time too, which a write that puts the bytes and modified time back
 *  still moves. */
export type Identity = { size: number; mtimeNs: string; ctimeNs?: string };

/** A staged file's identity and inode, which its rename keeps: what finds a placement whose place went unrecorded. */
type Staged = Identity & { ino?: string };

/** A file with its inode. */
export type Stamp = Identity & { ino: string };

/** The file a move found, and the file at its new place as it landed: the same one after a rename, across disks the
 *  copy of it. `rewritten`: written to between the move's last look and its rename, so what was read of its bytes
 *  before is stale. */
export type Moved = { was: Stamp; now: Stamp; rewritten: boolean };

/** What a row keeps of a moved file's bytes (`had`): one written to as it moved takes its size from where it landed,
 *  and its hash goes, for the backfill to read again. */
export function bytesAfter<T extends { size: number | null; contentSha256: string | null }>(
  moved: Moved | "stayed",
  had: T,
): { size: number | T["size"]; contentSha256: string | null } {
  if (moved !== "stayed" && moved.rewritten) return { size: moved.now.size, contentSha256: null };
  return { size: had.size, contentSha256: had.contentSha256 };
}

/** What an operation may do to storage, written before it does it (Journal 2). */
export type Entry =
  /** A file placed at one of `candidates`: undone only at the one its "placed" entry names, or, with none recorded,
   *  where the file is still `staged`, the same inode included. */
  | { t: "place"; candidates: string[]; staged: Staged }
  /** A file removed once the operation commits, only while it's still `identity`, its inode too where recorded (Journal
   *  5). `copy`: a move across disks' original, removed only while its copy at that place is still as it landed. */
  | { t: "remove"; path: string; identity: Staged | null; copy?: Stamp & { path: string } }
  /** A copy across disks under way, at a name carrying the operation's id: undone whatever it holds. */
  // `copy`: the file the copy wrote, once it's known; a temp without it is a copy cut short, whatever is there its own.
  | { t: "temp"; path: string; copy?: Stamp }
  /** Where a placement went: undone only while the file there is still `staged`, and reported when it isn't. */
  | { t: "placed"; path: string; staged: Staged }
  /** A file moved from `from` to `to` by a rename, put back only while it's still `identity` and `from` is free. `via`
   *  is a case-only rename's name between the two, in a folder that folds case. `stayed`: no rename took it, as one
   *  refused before it or a copy across disks, so it's still at `from`, whatever it holds now. */
  | { t: "move"; from: string; to: string; identity: Staged; via?: string; stayed?: true };

export type Op = { readonly id: string; readonly printId: string };

/** What became of an operation: "unknown" also when it was aborted but what it placed or moved couldn't all be taken
 *  back yet, so the rows may not name where the files are until that's done. */
export type Outcome = "committed" | "aborted" | "unknown";

/** A repeated request whose first is still under way in this process (Journal 6). */
export class OperationBusyError extends HttpError {
  constructor() {
    super(409, "The same change is still being made; try again in a moment", "operation_in_progress");
  }
}

/** An earlier change to the model whose outcome couldn't be read yet (Journal 4, Lane 8). Transient: a queued import
 *  tries again, and its next try settles it first. */
export class OperationUnsettledError extends HttpError {
  constructor() {
    super(503, "An earlier change to this model is still settling; try again in a moment", "still_settling", true);
  }
}

// This process's operations under way, their entries, the ones of each model whose outcome couldn't be read, and how
// many files were left alone because they weren't the ones journalled.
const live = new Map<string, Entry[]>();
const unknown = new Map<string, Set<string>>();
let mismatched = 0;

function identityOf(state: FileState): Identity | null {
  return state.state === "file" ? { size: state.size, mtimeNs: state.mtimeNs } : null;
}

/** Starts an operation on the model in the caller's turn. A `clientKey` already used answers with what the first one
 *  did (`replay`), or 409 while that one is still under way here; one that was aborted runs again. An earlier
 *  operation of the model whose outcome went unread is settled first, and a 503 answers while it can't be (Lane 8). */
export async function beginOp(
  lane: Lane,
  kind: string,
  o: { printId: string; userId?: string | null; clientKey?: string; fingerprint?: string | null },
): Promise<{ op: Op } | { replay: Prisma.JsonValue | null }> {
  assertLane(lane, o.printId);
  await settleUnknown(o.printId);
  let replacing: string | null = null;
  if (o.clientKey) {
    const prior = await prisma.modelOperation.findUnique({ where: { clientKey: o.clientKey } });
    // A key names one change of one model, by one person: another's is a request made wrong.
    if (prior && (prior.printId !== o.printId || prior.userId !== (o.userId ?? null))) {
      throw new HttpError(409, "This request's key was already used for another change", "operation_key_reused");
    }
    if (prior?.status === "RUNNING") {
      if (live.has(prior.id)) throw new OperationBusyError();
      const outcome = await settle(prior.id);
      if (outcome === "unknown") throw new OperationUnsettledError();
    }
    const now = prior && (await prisma.modelOperation.findUnique({ where: { id: prior.id } }));
    if (now?.status === "COMMITTED") return { replay: now.result };
    // A try that failed is tried again only with what it was sent: other bytes under its key are another file.
    const sent = (now?.result as { fingerprint?: string } | null)?.fingerprint;
    if (now?.status === "ABORTED" && sent && o.fingerprint && sent !== o.fingerprint) {
      throw new HttpError(409, "This request's key was already used for a different file", "operation_key_reused");
    }
    // Run again only once what it placed is taken back: an undo that fails throws here, and the key waits. Its row
    // and key stay until this try's row takes them over.
    if (now?.status === "ABORTED") {
      await undo(now.id, now.entries, now.clientKey);
      replacing = now.id;
    }
  }
  const id = randomUUID();
  await prisma.modelOperation.create({
    data: {
      id,
      printId: o.printId,
      userId: o.userId ?? null,
      kind,
      bootId: BOOT_ID,
      clientKey: replacing ? null : (o.clientKey ?? null),
      // What a keyed try was sent, kept from its start so a try again after it fails is told by it; a commit's own
      // result takes its place.
      ...(o.clientKey && o.fingerprint ? { result: { fingerprint: o.fingerprint } } : {}),
    },
  });
  if (replacing) {
    // The key passes from the failed try to this one in one step: a try again that can't start leaves it with the
    // failed try, which still refuses other bytes.
    try {
      await prisma.$transaction([
        prisma.modelOperation.delete({ where: { id: replacing } }),
        prisma.modelOperation.update({ where: { id }, data: { clientKey: o.clientKey } }),
      ]);
    } catch (err) {
      // Removed only while the key never reached it: a handover whose answer was lost may have committed, and that
      // row, keyed, is the key's now, for the next try to settle.
      await prisma.modelOperation.deleteMany({ where: { id, clientKey: null } }).catch(() => undefined);
      throw err;
    }
  }
  live.set(id, []);
  return { op: { id, printId: o.printId } };
}

/** Writes entries to the operation's row before storage changes (Journal 2). */
/** Rewrites the operation's entry at `at`, as a step learns what it did. */
async function amend(op: Op, at: number, entry: Entry): Promise<void> {
  const all = (live.get(op.id) ?? []).map((one, i) => (i === at ? entry : one));
  await prisma.modelOperation.update({
    where: { id: op.id },
    data: { entries: all as unknown as Prisma.InputJsonValue },
  });
  live.set(op.id, all);
}

export async function intend(op: Op, entries: Entry[]): Promise<void> {
  const all = [...(live.get(op.id) ?? []), ...entries];
  await prisma.modelOperation.update({
    where: { id: op.id },
    data: { entries: all as unknown as Prisma.InputJsonValue },
  });
  live.set(op.id, all);
}

/** Places the staged file at the first of `candidates` that's free, by a rename under the claim, journalled first; the
 *  folder is synced after, so the placement survives a power cut (Journal 7). Across disks (EXDEV) it's copied to a
 *  journalled name in the destination folder, synced, then renamed. A folder a prune removes meanwhile is made again,
 *  up to three times (Staging 5). Throws 409 when every candidate is taken. */
export async function place(op: Op, staged: string, candidates: readonly string[]): Promise<string> {
  const { entry } = await placement(staged, candidates);
  await intend(op, [entry]);
  const { to, at } = await renameIntoPlace(op, staged, candidates, entry.staged);
  await intend(op, [{ t: "placed", path: to, staged: at }]);
  await syncChain(path.dirname(to));
  return to;
}

/** Places a new model's staged files: every placement journalled in one write before the first rename (Journal 2), and
 *  none recorded after, so a model of thousands of files costs one write while they stay on one disk (one copied across
 *  disks journals its copy too). An undo finds each at its candidates by the
 *  file staged and its inode (Journal 5 and 8). The folders are synced once each. Returns where each went. */
export async function placeAll(
  op: Op,
  items: readonly { staged: string; candidates: readonly string[] }[],
): Promise<string[]> {
  const entries: Extract<Entry, { t: "place" }>[] = [];
  for (const item of items) entries.push((await placement(item.staged, item.candidates)).entry);
  if (entries.length) await intend(op, entries);
  const placed: string[] = [];
  for (const [at, item] of items.entries()) {
    placed.push((await renameIntoPlace(op, item.staged, item.candidates, entries[at].staged)).to);
  }
  for (const folder of new Set(placed.map((to) => path.dirname(to)))) await syncChain(folder);
  return placed;
}

/** What placing `staged` journals: its candidates, and the file as it's staged, synced first. */
async function placement(
  staged: string,
  candidates: readonly string[],
): Promise<{ entry: Extract<Entry, { t: "place" }> }> {
  const state = await entryState(staged, "journal.place");
  const identity = identityOf(state);
  if (!identity || state.state !== "file") throw new Error(`Nothing is staged at ${staged}`);
  await syncEntry(staged);
  return { entry: { t: "place", candidates: [...candidates], staged: { ...identity, ino: state.ino } } };
}

/** Renames `staged` to the first free candidate under the claim, or copies it across disks; 409 when none is free.
 *  Returns the place and the file now there. */
async function renameIntoPlace(
  op: Op,
  staged: string,
  candidates: readonly string[],
  identity: Staged,
): Promise<{ to: string; at: Staged }> {
  for (const to of candidates) {
    for (let tries = 0; tries < 3; tries++) {
      await makeFolder(path.dirname(to));
      const outcome = await claim(async () => {
        if ((await entryState(to, "journal.place")).state !== "missing") return "taken";
        try {
          await renameEntry(staged, to, "journal.place");
          return "placed";
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code === "EXDEV") return "other disk";
          if (code === "ENOENT" && (await entryState(staged, "journal.place")).state === "file") return "folder gone";
          throw err;
        }
      }, op.printId);
      if (outcome === "taken") break;
      if (outcome === "folder gone") continue;
      if (outcome !== "other disk") return { to, at: identity };
      const { copied, ino } = await placeAcross(op, staged, to);
      // And still the copy where it landed, as a moved file is looked at: another put there since stays, refused.
      if (!sameStamp(await entryState(to, "journal.landed"), { ...copied, ino })) {
        throw new HttpError(409, "The file changed while it was being copied; try again", "file_changed");
      }
      return { to, at: { ...copied, ino } };
    }
  }
  throw new HttpError(409, "Another file was just saved at the same path; try again");
}

/** A copy at a journalled name beside `to`, synced, then renamed: no partial file sits at a final path. The copy is
 *  made from the file opened, which has to be `was` when that's given (a model's file moved): one put in its place a
 *  moment before is refused (409), never copied. */
async function placeAcross(
  op: Op,
  staged: string,
  to: string,
  was?: Stamp,
): Promise<{ copied: Identity; ino: string; sourceCtimeNs: string }> {
  log.info("placing a file across disks, by a copy", { op: op.id, to });
  // Named by the operation and the step alone (a long name with its id added could pass the disk's limit on one
  // name): each copy an operation makes has its own, so one's undo never mistakes another's for it.
  const tempAt = live.get(op.id)?.length ?? 0;
  const temp = path.join(path.dirname(to), `.thingport-${op.id}-${tempAt}.part`);
  // Started in this process before it's journalled: an undo here, whichever step fails, takes a file at its name only
  // by what it learns of the copy, never unseen.
  copiesOpened.set(op.id, (copiesOpened.get(op.id) ?? new Map<string, string | null>()).set(temp, null));
  // Journalled before the copy starts, so a crash mid-copy leaves nothing the journal can't find.
  await intend(op, [{ t: "temp", path: temp }]);
  // A model's file is opened as a move looks at it, a link not followed (Fs 1): one put in its place is refused.
  const source = await openStored(staged, was ? "journal.move" : "journal.place", { follow: !was });
  let made: Stamp;
  if (!source) {
    if (was) throw new HttpError(409, "The file changed while it was being copied; try again", "file_changed");
    throw new Error(`The staged file at ${staged} is gone`);
  }
  try {
    const changedSince =
      was &&
      (source.ino !== was.ino ||
        source.size !== was.size ||
        source.mtimeNs !== was.mtimeNs ||
        (was.ctimeNs !== undefined && source.ctimeNs !== was.ctimeNs));
    if (changedSince) {
      throw new HttpError(409, "The file changed while it was being copied; try again", "file_changed");
    }
    // Known at once, in memory, before either handle is closed or the journal amended: any of them failing still
    // leaves an undo in this process the copy's stamp.
    made = await copyOpened(source.handle, temp, source.size, {
      opened: (ino) =>
        copiesOpened.set(op.id, (copiesOpened.get(op.id) ?? new Map<string, string | null>()).set(temp, ino)),
      written: (stamp) => {
        copiesWritten.set(op.id, (copiesWritten.get(op.id) ?? new Map<string, Stamp>()).set(temp, stamp));
      },
    });
    // Its change time too, which a writer that puts the bytes and modified time back still moves: the copy is of one
    // version of the original only while that stayed.
    if (was && String((await source.handle.stat({ bigint: true })).ctimeNs) !== source.ctimeNs) {
      throw new HttpError(409, "The file changed while it was being copied; try again", "file_changed");
    }
  } catch (err) {
    if ((err as { code?: string } | null)?.code === "ESHORT") {
      throw new HttpError(409, "The file changed while it was being copied; try again", "file_changed");
    }
    throw err;
  } finally {
    await source.handle.close();
  }
  // Its own copy, by its inode and stamp, so an undo takes away only that and not a file put in its place.
  await amend(op, tempAt, { t: "temp", path: temp, copy: made });
  // Already synced, through the handle that wrote it (copyOpened).
  const state = await entryState(temp, "journal.place");
  const copied = identityOf(state);
  if (!copied || state.state !== "file") throw new Error(`The copy at ${temp} is gone`);
  // Still the file the copy wrote, its change time too while it's at its journalled name (the rename that installs it
  // moves that): one put there or written to in place since isn't installed.
  if (
    state.ino !== made.ino ||
    state.size !== made.size ||
    state.mtimeNs !== made.mtimeNs ||
    state.ctimeNs !== made.ctimeNs
  ) {
    throw new HttpError(409, "The file changed while it was being copied; try again", "file_changed");
  }
  // Its final place only: the journalled name is the temp entry's, whose undo knows the copy by its change time too,
  // so one written to there since stays.
  await intend(op, [{ t: "place", candidates: [to], staged: { ...copied, ino: state.ino } }]);
  await claim(async () => {
    if ((await entryState(to, "journal.place")).state !== "missing") {
      throw new HttpError(409, "Another file was just saved at the same path; try again");
    }
    // Looked at again just before it's installed: no claim keeps another writer from its journalled name.
    if (!sameStamp(await entryState(temp, "journal.place"), made)) {
      throw new HttpError(409, "The file changed while it was being copied; try again", "file_changed");
    }
    await renameEntry(temp, to, "journal.place");
  }, op.printId);
  return { copied, ino: state.ino, sourceCtimeNs: source.ctimeNs };
}

/** Moves a model's file from `from` to `to` by a rename under the claim, journalled first (only the file `expected`, when
 *  that's given); both folders are synced after
 *  (Journal 7). A file that isn't there is "missing" and nothing is journalled: the caller reports it and keeps its
 *  row. A case-only rename in a folder that folds case goes through a journalled name. Across disks (EXDEV) the file is
 *  copied beside its place, and the original removed once the operation commits (Journal 5). A folder a prune removes
 *  meanwhile is made again (Staging 5). Throws 409 when `to` holds another file, or when the original changes while
 *  it's copied. Returns what was moved (Moved). */
export async function move(op: Op, from: string, to: string, expected?: Stamp): Promise<Moved | "missing"> {
  // Not followed, here or at any look after: a link is no file to move, as a folder isn't, so one is never taken away
  // from where its target is found.
  const found = await entryState(from, "journal.move");
  const identity = identityOf(found);
  if (!identity || found.state !== "file") return "missing";
  const was: Stamp = { ...identity, ino: found.ino };
  // Its change time too, compared at the looks before the rename or the copy (not across a rename, which moves it): a
  // write that puts the size and modified time back is still seen.
  const looked: Stamp = { ...was, ctimeNs: found.ctimeNs };
  // Told which file it's for (one this turn moved there): another put in its place since isn't moved for it.
  if (expected && !sameStamp(found, expected)) {
    throw new HttpError(409, "The file changed since it was moved there; it stays", "file_changed");
  }
  // The file as it landed, when it was written to between the last look and the rename.
  let landedAs: Stamp | undefined;
  // Its change time as it landed, after the rename (which moves it): the caller's last look compares it.
  let landedChange: string | undefined;
  let rewritten = false;
  const changed = () => new HttpError(409, "The file changed while it was being moved; try again", "file_changed");
  const caseOnly = from !== to && from.toLowerCase() === to.toLowerCase();
  const steps = live.get(op.id)?.length ?? 0;
  const via = caseOnly ? path.join(path.dirname(to), `.thingport-${op.id}-${steps}.move`) : undefined;
  const entry: Extract<Entry, { t: "move" }> = {
    t: "move",
    from,
    to,
    identity: { ...identity, ino: found.ino },
    ...(via ? { via } : {}),
  };
  await intend(op, [entry]);
  // Not renamed: its undo has nothing to put back, so a file written to at `from` since isn't one it couldn't.
  const keptInPlace = () => amend(op, steps, { ...entry, stayed: true });
  for (let tries = 0; tries < 3; tries++) {
    await makeFolder(path.dirname(to));
    const outcome = await claim(async () => {
      // The source is looked at again last, right before the rename, so it takes the file found, not one put in its
      // place while the target was looked at.
      const sourceChanged = async () => !sameStamp(await entryState(from, "journal.source"), looked);
      if ((await entryState(to, "journal.target")).state !== "missing") {
        if (!via || !(await sameEntry(from, to, "journal.target"))) return "taken";
        // A rename replaces what's at its destination: a file at the journalled name isn't this move's to replace.
        // Looked at before the source, which stays the last look before the rename.
        if ((await entryState(via, "journal.target")).state !== "missing") return "taken";
        if (await sourceChanged()) return "changed";
        await renameEntry(from, via, "journal.move");
        try {
          // Looked at again right before the second step, by its inode alone (one written to in place is still the
          // file moved): a file put at the journalled name meanwhile isn't taken to the new one.
          // The new spelling first, freed by the first step: a file put there meanwhile isn't renamed over.
          if ((await entryState(to, "journal.target")).state !== "missing") return "lost";
          const between = await entryState(via, "journal.source");
          if (between.state !== "file" || between.ino !== was.ino) return "lost";
          await renameEntry(via, to, "journal.move");
        } catch (err) {
          // Halfway (the look or the second step failed): back to its old name, while nothing took its place and the
          // file at the journalled one, looked at last, right before the rename, is this inode.
          if ((await entryState(from, "journal.move")).state === "missing") {
            const there = await entryState(via, "journal.move");
            if (there.state === "file" && there.ino === was.ino) {
              await renameEntry(via, from, "journal.move");
              rememberPutBack(op.id, from, was.ino);
            }
          }
          throw err;
        }
        return "moved";
      }
      if (await sourceChanged()) return "changed";
      try {
        await renameEntry(from, to, "journal.move");
        return "moved";
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === "EXDEV") return "other disk";
        if (code === "ENOENT" && (await entryState(from, "journal.move")).state === "file") return "folder gone";
        throw err;
      }
    }, op.printId);
    if (outcome === "changed") {
      await keptInPlace();
      throw changed();
    }
    // Renamed to the journalled name, then taken from it: its undo looks for it by its inode, and finds what it can.
    if (outcome === "lost") throw changed();
    if (outcome === "taken") {
      await keptInPlace();
      throw new HttpError(409, `Storage path already exists: ${path.relative(STORAGE, to)}`);
    }
    if (outcome === "folder gone") continue;
    if (outcome === "moved") {
      // A rename keeps the inode. None at the new place, or another inode, can't be told from the moved file taken away
      // after it: refused, and its undo reports what it can't find. The same inode written to in the moment between
      // the last look and the rename is the file moved: journalled as it is now, so an undo puts it back.
      let landed: FileState;
      try {
        landed = await entryState(to, "journal.landed");
      } catch (err) {
        // Unlooked at, it may have been written to as it moved, which its undo couldn't recognize: it goes back now.
        await putBack(op, from, to, was.ino, via);
        throw err;
      }
      if (landed.state !== "file" || landed.ino !== was.ino) throw changed();
      landedChange = landed.ctimeNs;
      if (!sameStamp(landed, was)) {
        landedAs = { size: landed.size, mtimeNs: landed.mtimeNs, ino: landed.ino };
        rewritten = true;
        try {
          await amend(op, steps, { ...entry, identity: landedAs });
        } catch (err) {
          // Unrecorded, its undo would look for the file as it was before the write and leave it here: it goes back
          // now, while the file here is surely the one the rename took.
          await putBack(op, from, to, was.ino, via);
          throw err;
        }
      }
    }
    let now: Stamp = { ...(landedAs ?? was), ...(landedChange === undefined ? {} : { ctimeNs: landedChange }) };
    if (outcome === "other disk") {
      await keptInPlace();
      const { copied, ino, sourceCtimeNs } = await placeAcross(op, from, to, looked);
      // The original as the copy read it, its change time too: a write that puts its bytes and modified time back
      // refuses the move until it commits, and keeps the original from its removal after.
      const original: Stamp = { ...was, ctimeNs: sourceCtimeNs };
      const removalAt = (live.get(op.id)?.length ?? 0) + 1;
      const removal: Extract<Entry, { t: "remove" }> = {
        t: "remove",
        path: from,
        identity: original,
        copy: { path: to, ...copied, ino },
      };
      await intend(op, [{ t: "placed", path: to, staged: { ...copied, ino } }, removal]);
      // The copy is of the file found only while the original is still that file after it: a row keeps nothing read
      // of other bytes.
      if (!sameStamp(await entryState(from, "journal.move"), original)) {
        throw new HttpError(409, "The file changed while it was being copied; try again", "file_changed");
      }
      // And the copy still where it landed, as a rename's file is looked at.
      const landed = await entryState(to, "journal.landed");
      if (landed.state !== "file" || !sameStamp(landed, { ...copied, ino })) throw changed();
      // Its change time as it is now, after the rename that moved it: the original goes only while the copy still has
      // it, so a copy written to in place since, its size and modified time put back, keeps the original; an undo
      // takes the copy away only while it has it, leaving one written to; and the caller's last look before its
      // commit sees such a write too.
      const landedCopy: Stamp = { ...copied, ino, ctimeNs: landed.ctimeNs };
      await amend(op, removalAt - 1, { t: "placed", path: to, staged: landedCopy });
      await amend(op, removalAt, { ...removal, copy: { path: to, ...landedCopy } });
      now = landedCopy;
    }
    await syncChain(path.dirname(to));
    await syncEntry(path.dirname(from));
    // The file found as first looked at, its change time with it, for facts read of it before the move (factsMoved).
    return { was: looked, now, rewritten };
  }
  throw new Error(`The folder ${path.dirname(to)} kept going away`);
}

/** Whether `state` is the file an entry journalled: its size and modified time, and its inode where the entry recorded
 *  one, so another file that looks the same, put there since, isn't taken for it. */
function journalledFile(state: FileState, identity: Staged): boolean {
  return (
    sameIdentity(state, identity) &&
    (identity.ino === undefined || (state.state === "file" && state.ino === identity.ino)) &&
    sameChange(state, identity)
  );
}

/** Whether `state` is the file `stamp` was taken of: its inode, size and modified time, and its change time where the
 *  stamp has one. */
export function sameStamp(state: FileState, stamp: Stamp): boolean {
  return (
    state.state === "file" &&
    state.ino === stamp.ino &&
    state.size === stamp.size &&
    state.mtimeNs === stamp.mtimeNs &&
    sameChange(state, stamp)
  );
}

function sameChange(state: FileState, identity: Identity): boolean {
  return identity.ctimeNs === undefined || (state.state === "file" && state.ctimeNs === identity.ctimeNs);
}

/** A file a move would leave where it is, looked at as move looks: the file there (its stamp, for a later look to tell
 *  it by), else "missing". */
export async function stayed(abs: string): Promise<Stamp | "missing"> {
  const found = await entryState(abs, "rename.look");
  const identity = identityOf(found);
  // Its change time too: nothing renames it before the caller's last look, which a write since that put the size and
  // modified time back still fails.
  return identity && found.state === "file" ? { ...identity, ino: found.ino, ctimeNs: found.ctimeNs } : "missing";
}

/** Syncs `dir` and every folder above it up to STORAGE, so a power cut keeps the file and the folders on its way: one
 *  of them may have been made by another model's placement that hasn't synced it yet (Journal 7). */
async function syncChain(dir: string): Promise<void> {
  for (let at = dir; ; at = path.dirname(at)) {
    await syncEntry(at);
    if (at === STORAGE || !at.startsWith(STORAGE + path.sep)) return;
  }
}

/** The files the operation removes once it commits, as they are now. */
export async function removalOf(abs: string): Promise<Entry> {
  // Followed, unlike a move's looks: removing a link takes away the link alone, never what it points at, so a model's
  // link goes with the model.
  const state = await fileState(abs, "journal.remove");
  const identity = state.state === "file" ? { size: state.size, mtimeNs: state.mtimeNs, ino: state.ino } : null;
  return { t: "remove", path: abs, identity };
}

/** Removes rows and their files in one operation of the caller's turn: the files journalled first, each looked at, so a
 *  disk that can't answer stops it before anything goes; the rows written by `write` in the commit; the files after it,
 *  each while it's still the one journalled (Journal 5). A `write` that throws leaves everything as it was. */
export async function removeWithRows(
  lane: Lane,
  printId: string,
  kind: string,
  files: readonly string[],
  write: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<void> {
  const begun = await beginOp(lane, kind, { printId });
  if ("replay" in begun) throw new Error("A removal has no key to replay");
  const { op } = begun;
  try {
    const removals: Entry[] = [];
    for (const file of files) removals.push(await removalOf(file));
    await intend(op, removals);
  } catch (err) {
    throw await abandon(op, err);
  }
  await commit(op, write, { reread: async () => undefined });
}

/** Writes the operation's rows and flips its status in one transaction (Journal 3), then removes what it journalled
 *  removing (Journal 5). A failure whose outcome went unread is settled, never guessed (Journal 4): committed after all,
 *  the value is read back through `reread`; aborted, what it placed is taken back and the error thrown; unknown, a 503,
 *  and the model's next turn settles it first (Lane 8). */
export async function commit<T>(
  op: Op,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
  o: { result?: (value: T) => Prisma.InputJsonValue; reread: (result: Prisma.JsonValue | null) => Promise<T> },
): Promise<T> {
  let value: T;
  try {
    await checkpoint("commit:journal", { path: op.printId });
    value = await prisma.$transaction(
      async (tx) => {
        const flipped = await tx.$executeRaw`
          UPDATE "ModelOperation" SET "status" = 'COMMITTED', "settledAt" = now()
          WHERE "id" = ${op.id} AND "status" = 'RUNNING'`;
        if (flipped !== 1) throw new Error(`Operation ${op.id} was settled before it could commit`);
        const written = await write(tx);
        await raiseRevision(tx, [op.printId]);
        if (o.result) await tx.modelOperation.update({ where: { id: op.id }, data: { result: o.result(written) } });
        return written;
      },
      { timeout: 30_000 },
    );
  } catch (err) {
    const outcome = await settle(op.id);
    if (outcome === "unknown") {
      rememberUnknown(op);
      throw new OperationUnsettledError();
    }
    if (outcome === "aborted") throw err;
    const row = await prisma.modelOperation.findUnique({ where: { id: op.id } });
    value = await o.reread(row?.result ?? null);
  } finally {
    live.delete(op.id);
  }
  await finishCommitted(op.id).catch((err: unknown) =>
    log.warn("couldn't finish a committed operation's removals; the next start does", { op: op.id, err }),
  );
  return value;
}

/** Ends an operation that won't commit: what it placed is taken back. Never throws; an outcome it can't read is left
 *  for the model's next turn (Lane 8), and answered as "unknown", so a caller that would read what it placed can tell. */
export async function abort(op: Op): Promise<Outcome> {
  try {
    const outcome = await settle(op.id);
    if (outcome === "unknown") rememberUnknown(op);
    return outcome;
  } catch (err) {
    rememberUnknown(op);
    log.warn("couldn't abort an operation", { op: op.id, err });
    return "unknown";
  } finally {
    live.delete(op.id);
  }
}

/** Ends an operation that won't commit (abort) and answers what to throw for it: `err`, or OperationUnsettledError (503)
 *  when what it placed or moved couldn't all be taken back, since the rows may not name where its files are until the
 *  model's next turn settles it (Lane 8). `throw await abandon(op, err)`. */
export async function abandon(op: Op, err: unknown): Promise<unknown> {
  return (await abort(op)) === "unknown" ? new OperationUnsettledError() : err;
}

/** Journal 4: flips a RUNNING operation to ABORTED, waiting up to 5 s for a commit in flight. One row changed: what it
 *  placed is undone. None: its status says what to finish. A timeout: unknown. */
export async function settle(opId: string): Promise<Outcome> {
  let flipped: number;
  try {
    flipped = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
      return tx.$executeRaw`
        UPDATE "ModelOperation" SET "status" = 'ABORTED', "settledAt" = now()
        WHERE "id" = ${opId} AND "status" = 'RUNNING'`;
    });
  } catch (err) {
    log.warn("couldn't read an operation's outcome", { op: opId, err });
    return "unknown";
  }
  const row = await prisma.modelOperation.findUnique({ where: { id: opId } }).catch(() => undefined);
  if (row === undefined) return "unknown";
  // Settled and cleaned up already (Journal 9): nothing of it is left to do.
  if (row === null) {
    forgetUnknown(opId);
    return "aborted";
  }
  if (flipped === 1 || row.status === "ABORTED") {
    // Undone before the model's rows are read again: one that fails leaves a file away from where its row says, so
    // it's unsettled, retried by the model's next turn (Lane 8) or the next start.
    try {
      await undo(opId, row.entries, row.clientKey);
    } catch (err) {
      log.warn("couldn't take back what an aborted operation placed or moved; its model's next turn tries again", {
        op: opId,
        err,
      });
      return "unknown";
    }
    forgetUnknown(opId);
    return "aborted";
  }
  await finishCommitted(opId).catch((err: unknown) =>
    log.warn("couldn't finish a committed operation's removals; the next start does", { op: opId, err }),
  );
  forgetUnknown(opId);
  return "committed";
}

/** Takes back what an aborted operation placed, where the file is still the one it staged, and the folders placing it
 *  made, while they're empty. */
async function undo(opId: string, entries: Prisma.JsonValue, clientKey: string | null): Promise<void> {
  const all = entriesOf(entries);
  const placed = new Set(all.flatMap((entry) => (entry.t === "placed" ? [entry.path] : [])));
  // Last first: a move put back frees the place an earlier step of the operation may have come from.
  for (const entry of all.toReversed()) {
    if (entry.t === "move") {
      await moveBack(opId, entry);
      continue;
    }
    if (entry.t === "placed") {
      const there = await entryState(entry.path, "journal.undo");
      if (journalledFile(there, entry.staged)) await removeFile(entry.path, "journal.undo");
      else if (there.state !== "missing") reportMismatch(opId, entry.path, "place");
      await pruneEmptyFolders(path.dirname(entry.path), STORAGE);
      continue;
    }
    // A recorded placement is its "placed" entry's alone: a candidate it passed over holds another's file. One whose
    // place went unrecorded (a crash right after its rename) is looked for at every candidate, and taken only where the
    // file is its own, by its inode too: another's file at a candidate is no mismatch.
    const recorded = entry.t === "place" && entry.candidates.some((c) => placed.has(c));
    const candidates = entry.t === "place" && !recorded ? entry.candidates : [];
    const temps = entry.t === "temp" ? [entry.path] : [];
    for (const candidate of [...candidates, ...temps]) {
      const there = await entryState(candidate, "journal.undo");
      if (entry.t === "temp") {
        const copy = entry.copy ?? copiesWritten.get(opId)?.get(candidate);
        // One that failed before it was written whole: in this process, the inode its exclusive open made, and none
        // (null) where that couldn't be read, so what's there is left; only after a restart is it taken unseen.
        const openedAs = copiesOpened.get(opId)?.get(candidate);
        const own = copy
          ? sameStamp(there, copy)
          : openedAs === undefined || (openedAs !== null && there.state === "file" && there.ino === openedAs);
        if (there.state === "file" && own) {
          await removeFile(candidate, "journal.undo");
        }
      } else if (entry.t === "place" && sameIdentity(there, entry.staged)) {
        // One journalled before inodes were recorded can't tell its file from another that looks the same: it's left,
        // and counted.
        if (entry.staged.ino === undefined) reportMismatch(opId, candidate, "place");
        else if (there.state === "file" && there.ino === entry.staged.ino) await removeFile(candidate, "journal.undo");
      }
      await pruneEmptyFolders(path.dirname(candidate), STORAGE);
    }
  }
  await cleanedUp(opId, clientKey);
}

/** The files moves put back at once, by operation: each one's old place and inode. Only with this word for it does an
 *  undo take a file at its old place by its inode alone, written to since. It's kept in memory, as what couldn't be
 *  journalled, so after a restart such a file is left and counted, as any the undo can't recognize is. */
const putBackAtOnce = new Map<string, Set<string>>();

/** The copies placements across disks wrote, by operation: each one's journalled name and the file written there, kept
 *  in memory as well, as their journal entry may not take it. After a restart a copy with no stamp journalled is one
 *  cut short, taken away whatever is there. */
const copiesWritten = new Map<string, Map<string, Stamp>>();

/** The inode each of those copies' exclusive open made, by operation and journalled name, told before a byte is
 *  written (null from the copy's start until then): an undo in this process takes away a copy that failed part-way
 *  only while it's that file. */
const copiesOpened = new Map<string, Map<string, string | null>>();

function rememberPutBack(opId: string, from: string, ino: string): void {
  const files = putBackAtOnce.get(opId) ?? new Set<string>();
  files.add(JSON.stringify([from, ino]));
  putBackAtOnce.set(opId, files);
}

/** Whether `state`, at `from`, is the file the operation's move put back there at once. */
function putBackThere(opId: string, from: string, state: FileState): boolean {
  return state.state === "file" && !!putBackAtOnce.get(opId)?.has(JSON.stringify([from, state.ino]));
}

/** A move's file put back at once, when its new identity couldn't be journalled: only the inode the rename took, only
 *  into a free place, or a case-only move's old spelling through `via`. Never throws; what it can't put back is
 *  counted. */
async function putBack(op: Op, from: string, to: string, ino: string, via?: string): Promise<void> {
  try {
    const back = await claim(async () => {
      // Into a free place, or where the disk folds case through `via`, as the old spelling finds this same file.
      const free = (await entryState(from, "journal.undo")).state === "missing";
      const through = free ? undefined : via && (await sameEntry(to, from, "journal.undo")) ? via : null;
      if (through === null) return false;
      // A file at the journalled name stays: a rename would replace it.
      if (through && (await entryState(through, "journal.undo")).state !== "missing") return false;
      // The file at the new place looked at last, right before it's renamed: one put there meanwhile stays.
      const there = await entryState(to, "journal.undo");
      if (there.state !== "file" || there.ino !== ino) return false;
      if (through) {
        await renameEntry(to, through, "journal.undo");
        // Looked at again before the second step, the old spelling first and the file at the journalled name last,
        // right before the rename: one put at either meanwhile stays where it is, for the undo to find.
        if ((await entryState(from, "journal.undo")).state !== "missing") return false;
        const between = await entryState(through, "journal.undo");
        if (between.state !== "file" || between.ino !== ino) return false;
        await renameEntry(through, from, "journal.undo");
        return true;
      }
      await renameEntry(to, from, "journal.undo");
      return true;
    }, op.printId);
    if (back) rememberPutBack(op.id, from, ino);
    // Its undo looks at the same entry and counts what it can't put back, once.
    if (!back) {
      log.warn("a moved file wasn't put back at once: another is in its way, which its undo leaves", { op: op.id, to });
      return;
    }
    await syncChain(path.dirname(from));
  } catch (err) {
    log.warn("couldn't put back a moved file its journal couldn't record", { op: op.id, err });
  }
}

/** Puts a moved file back where it came from: only the file the move journalled, only into a free place. One already
 *  there was never moved (or was copied across disks, whose copy the "placed" entry takes back). */
async function moveBack(opId: string, entry: Extract<Entry, { t: "move" }>): Promise<void> {
  if (entry.stayed) {
    await pruneEmptyFolders(path.dirname(entry.to), STORAGE);
    return;
  }
  // A case-only rename in a folder that folds case: both spellings find the file, so its old spelling is put back
  // through the journalled name, whether or not the rename had happened.
  const via = entry.via;
  if (via && (await sameEntry(entry.to, entry.from, "journal.undo"))) {
    // Already in its old spelling: never renamed, or put back at once by the move, written to since, which is taken by
    // its inode only on the move's word for it.
    const there = await entryState(entry.from, "journal.undo");
    const spelled = (await listFolder(path.dirname(entry.from))).includes(path.basename(entry.from));
    if (spelled && (journalledFile(there, entry.identity) || putBackThere(opId, entry.from, there))) {
      // Synced, as every put-back is, before the journal goes: the move's own put-back had none.
      await syncChain(path.dirname(entry.from));
      return;
    }
    if (!journalledFile(await entryState(entry.to, "journal.undo"), entry.identity)) {
      reportMismatch(opId, entry.to, "move");
      return;
    }
    // Looked at again under the claim, the journalled file last before each step: one put in its place meanwhile
    // stays, and is reported.
    const undone = await claim(async () => {
      // A file at the journalled name stays: a rename would replace it.
      if ((await entryState(via, "journal.undo")).state !== "missing") return entry.to;
      if (!journalledFile(await entryState(entry.to, "journal.undo"), entry.identity)) return entry.to;
      await renameEntry(entry.to, via, "journal.undo");
      if ((await entryState(entry.from, "journal.undo")).state !== "missing") return via;
      if (!journalledFile(await entryState(via, "journal.undo"), entry.identity)) return via;
      await renameEntry(via, entry.from, "journal.undo");
      return null;
    }, opId);
    if (undone) {
      reportMismatch(opId, undone, "move");
      return;
    }
    await syncChain(path.dirname(entry.from));
    return;
  }
  const atFrom = await entryState(entry.from, "journal.undo");
  // Never moved, or put back at once by the move (written to since, so taken by its inode, and only on the move's word
  // for it): only the folder made for it goes, while it's empty.
  const backByInode = entry.identity.ino !== undefined && putBackThere(opId, entry.from, atFrom);
  if (journalledFile(atFrom, entry.identity) || backByInode) {
    // Synced before the journal goes, as every put-back is: one at once whose own sync failed only logged it.
    await syncChain(path.dirname(entry.from));
    await pruneEmptyFolders(path.dirname(entry.to), STORAGE);
    return;
  }
  for (const at of [entry.to, ...(entry.via ? [entry.via] : [])]) {
    if (!journalledFile(await entryState(at, "journal.undo"), entry.identity)) continue;
    await makeFolder(path.dirname(entry.from));
    // The old path looked at first, then the file here last, right before each rename: one put here meanwhile stays.
    const back = await claim(async () => {
      if ((await entryState(entry.from, "journal.undo")).state !== "missing") {
        if (!(await sameEntry(at, entry.from, "journal.undo"))) return false;
        if (!journalledFile(await entryState(at, "journal.undo"), entry.identity)) return false;
        // A case-only rename in a folder that folds case: back through a name of its own.
        const aside = `${at}.back`;
        await renameEntry(at, aside, "journal.undo");
        if ((await entryState(entry.from, "journal.undo")).state !== "missing") return false;
        if (!journalledFile(await entryState(aside, "journal.undo"), entry.identity)) return false;
        await renameEntry(aside, entry.from, "journal.undo");
        return true;
      }
      if (!journalledFile(await entryState(at, "journal.undo"), entry.identity)) return false;
      await renameEntry(at, entry.from, "journal.undo");
      return true;
    }, opId);
    if (!back) {
      reportMismatch(opId, at, "move");
      return;
    }
    await syncChain(path.dirname(entry.from));
    await pruneEmptyFolders(path.dirname(at), STORAGE);
    return;
  }
  reportMismatch(opId, entry.to, "move");
}

/** An operation whose files are all settled: an unkeyed one's row goes (Journal 9); a keyed one's stays, for replays,
 *  with its entries emptied, so it's known to be done and may expire. */
async function cleanedUp(opId: string, clientKey: string | null): Promise<void> {
  if (clientKey) await prisma.modelOperation.updateMany({ where: { id: opId }, data: { entries: [] } });
  else await prisma.modelOperation.deleteMany({ where: { id: opId } });
  // Only once the row says it's done: an undo tried again, its row kept by a failed write, still knows its files.
  putBackAtOnce.delete(opId);
  copiesWritten.delete(opId);
  copiesOpened.delete(opId);
}

const MISMATCH: Record<"place" | "remove" | "move", string> = {
  place: "left a file the operation placed and was to take back: it's been changed since",
  remove: "left a file the operation was to remove: it isn't the one it journalled",
  move: "couldn't put back a file the operation moved: it's been changed since, or its old place is taken",
};

function reportMismatch(opId: string, file: string, what: "place" | "remove" | "move"): void {
  mismatched += 1;
  log.warn(MISMATCH[what], { op: opId, file });
}

/** Removes the files a committed operation journalled removing, each only while it's still the file journalled; one
 *  that isn't is left, and counted for System health. Then an unkeyed operation's row goes (Journal 9). */
async function finishCommitted(opId: string): Promise<void> {
  const row = await prisma.modelOperation.findUnique({ where: { id: opId } });
  if (!row || row.status !== "COMMITTED") return;
  for (const entry of entriesOf(row.entries)) {
    // The folders a committed move left, while they're empty.
    if (entry.t === "move") await pruneEmptyFolders(path.dirname(entry.from), STORAGE);
    if (entry.t !== "remove") continue;
    // Nothing was there when it was journalled: what's there now isn't the file this was to remove, as when a repair puts
    // the new plates where the missing ones were.
    if (entry.identity) {
      // The copy first, so the look at the original is the last before it goes.
      let copied: boolean;
      try {
        copied = await copyStillThere(entry);
      } catch (err) {
        // A copy that can't be looked at decides nothing once the original is gone: that removal is done. While the
        // original is there, it stays for the next try.
        if ((await fileState(entry.path, "journal.remove")).state !== "missing") throw err;
        await pruneEmptyFolders(path.dirname(entry.path), STORAGE);
        continue;
      }
      // Looked at as it was journalled (removalOf), a link followed.
      const there = await fileState(entry.path, "journal.remove");
      if (there.state !== "missing") {
        if (copied && journalledFile(there, entry.identity)) await removeFile(entry.path, "journal.remove");
        else reportMismatch(opId, entry.path, "remove");
      }
    }
    await pruneEmptyFolders(path.dirname(entry.path), STORAGE);
  }
  await cleanedUp(opId, row.clientKey);
}

/** Whether a removal's original may go as far as its copy is concerned: none recorded, or the copy still at its place
 *  as it landed (inode, size and modified time). One gone or changed since would leave the original the last of it. */
async function copyStillThere(entry: Extract<Entry, { t: "remove" }>): Promise<boolean> {
  if (!entry.copy) return true;
  return sameStamp(await entryState(entry.copy.path, "journal.remove"), entry.copy);
}

function entriesOf(value: Prisma.JsonValue): Entry[] {
  return Array.isArray(value) ? (value as unknown as Entry[]) : [];
}

function forgetUnknown(opId: string): void {
  for (const [printId, ids] of unknown) {
    if (ids.delete(opId) && !ids.size) unknown.delete(printId);
  }
}

function rememberUnknown(op: Op): void {
  const ids = unknown.get(op.printId) ?? new Set<string>();
  ids.add(op.id);
  unknown.set(op.printId, ids);
}

/** Lane 8: the model's operations whose outcome went unread, or whose undo failed, are settled at the start of its next
 *  turn, before anything reads its rows. */
settleBeforeTurns(async (printIds) => {
  for (const printId of printIds) await settleUnknown(printId);
});

async function settleUnknown(printId: string): Promise<void> {
  const ids = unknown.get(printId);
  if (!ids) return;
  for (const id of ids) {
    if ((await settle(id)) === "unknown") throw new OperationUnsettledError();
    ids.delete(id);
  }
  unknown.delete(printId);
}

export type ReconcileReport = { committed: number; aborted: number; unknown: number; pendingRows: number };

const KEPT_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/** At start-up, before the server listens: other boots' RUNNING operations are settled (Journal 4), committed ones'
 *  removals finished, develop's leftover "pending" rows deleted, and keyed operations settled over 7 days ago removed.
 *  Each stands alone: one that fails waits for the next start and shows in System health. Tests pass their own boots. */
export async function reconcileAtBoot(
  o: { bootIds?: string[]; dropPending?: (printId: string) => Promise<number> } = {},
): Promise<ReconcileReport> {
  const report: ReconcileReport = { committed: 0, aborted: 0, unknown: 0, pendingRows: 0 };
  const running = await prisma.modelOperation.findMany({
    where: { status: "RUNNING", bootId: o.bootIds ? { in: o.bootIds } : { not: BOOT_ID } },
    select: { id: true, printId: true },
  });
  // One left unsettled is the model's next turn's to retry, as well as the next start's.
  const unsettled = (id: string, printId: string | null) => {
    if (printId) rememberUnknown({ id, printId });
  };
  for (const { id, printId } of running) {
    const outcome = await settle(id).catch((): Outcome => "unknown");
    report[outcome] += 1;
    if (outcome === "unknown") unsettled(id, printId);
  }
  const settled = await prisma.modelOperation.findMany({
    // Keyed ones too: a committed one's removals, or an aborted one's undo, may not have finished. Both repeat safely.
    where: {
      status: { in: ["COMMITTED", "ABORTED"] },
      ...(o.bootIds ? { bootId: { in: o.bootIds } } : {}),
    },
    select: { id: true, printId: true },
  });
  for (const { id, printId } of settled) {
    if ((await settle(id).catch((): Outcome => "unknown")) === "unknown") unsettled(id, printId);
  }
  if (o.dropPending) {
    const pending = await prisma.printFile.findMany({
      where: { storagePath: "pending" },
      distinct: ["printId"],
      select: { printId: true },
    });
    for (const { printId } of pending) report.pendingRows += await o.dropPending(printId).catch(() => 0);
  }
  await prisma.modelOperation.deleteMany({
    // Only those whose files are settled: one still holding entries waits for its clean-up to succeed.
    where: {
      clientKey: { not: null },
      settledAt: { lt: new Date(Date.now() - KEPT_FOR_MS) },
      entries: { equals: [] },
    },
  });
  return report;
}

/** For System health: operations of earlier boots still RUNNING, and this boot's whose outcome couldn't be read. */
export async function unsettledOperations(): Promise<number> {
  // An earlier boot's, still RUNNING, or settled with files left to take back or remove (its entries kept): this
  // boot's settled ones between their commit and their clean-up are only passing through. One the next turn is also to
  // retry counts once.
  const remembered = [...unknown.values()].flatMap((ids) => [...ids]);
  const earlier = await prisma.modelOperation.count({
    where: {
      bootId: { not: BOOT_ID },
      id: { notIn: remembered },
      OR: [{ status: "RUNNING" }, { status: { in: ["COMMITTED", "ABORTED"] }, NOT: { entries: { equals: [] } } }],
    },
  });
  return earlier + remembered.length;
}

/** For System health: files left alone since this start because they weren't the ones an operation journalled. */
export function mismatchedFiles(): number {
  return mismatched;
}
