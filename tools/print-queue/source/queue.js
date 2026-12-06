// The queue itself, without a window: what a print job holds, how it moves between statuses and who moved it there,
// how the board sorts them, what a model's page shows for a person's jobs on it, and who already has a model queued.

/** The board's columns, in order. */
export const STATUSES = ["queued", "printing", "printed", "failed"];

/** Statuses a print is still waiting for or happening in: the ones that warn someone queueing the same model. */
export const ACTIVE = new Set(["queued", "printing"]);

/** A job's key among the user's shared entries. */
export const JOB = "job:";
// The most characters a notification's value may have.
const NOTIFY_TEXT = 200;

const TONES = { queued: "waiting", printing: "active", printed: "done", failed: "failed" };

/** A short id, without crypto.randomUUID, which a Thingport instance on plain http doesn't have. */
export function newId(now = Date.now(), random = Math.random) {
  return `${now.toString(36)}${random().toString(36).slice(2, 8)}`;
}

/** A model as a job in the queue, with the note it was asked with. */
export function newJob(model, now = new Date(), note = "") {
  return {
    status: "queued",
    modelId: model.id,
    name: model.name,
    note,
    queuedAt: now.toISOString(),
    startedAt: null,
    finishedAt: null,
  };
}

const text = (value) => typeof value === "string";
const maybeText = (value) => value === null || typeof value === "string";
/** Who started printing it or finished it: anyone the writer lets help, so not always the writer. */
const maybePerson = (value) =>
  value === undefined || value === null || (typeof value === "object" && text(value.id) && text(value.name));

/** Whether a shared value is a job this tool wrote, whole: anyone can write anything, and the board sorts by these. */
export function isJob(value) {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    STATUSES.includes(value.status) &&
    text(value.name) &&
    text(value.modelId) &&
    text(value.queuedAt) &&
    maybeText(value.startedAt) &&
    maybeText(value.finishedAt) &&
    text(value.note) &&
    maybePerson(value.printer)
  );
}

/** Whether a job opens its model to the people who see the queue: while it waits or prints, when it's needed. */
export function lends(job) {
  // Something else under a job's key, as someone printing it can write, lends nothing.
  return isJob(job) && ACTIVE.has(job.status);
}

/** Someone else's job `key` changed to `value`, as the `previous` and `next` that `shared.replace` takes. `before` is
 *  what was read, `{ value, lend }`: both are compared, so a change of theirs meanwhile wins. Their model stays lent
 *  while the job still waits or prints, and is lent again on its way back there where `mayLend`: they let the reader
 *  print theirs, which is their choice to lend, social features are on and the job still has its model. */
export function theirChange(key, before, value, mayLend = false) {
  const lent = Boolean(before.lend);
  return {
    previous: { key, store: "shared", value: before.value, lend: lent },
    next: { key, store: "shared", value, lend: (lent || mayLend) && lends(value) },
  };
}

/** The job in another status, with the times that status keeps and who moved it there (`by`, `{ id, name }`). */
export function moved(job, status, now = new Date(), by = null) {
  const at = now.toISOString();
  // Back in the queue: at its end, as though queued now, and nobody's to print yet.
  if (status === "queued") {
    const queued = { ...job, status, queuedAt: at, startedAt: null, finishedAt: null };
    delete queued.queueOrder;
    delete queued.printer;
    return queued;
  }
  const printer = by ? { id: by.id, name: by.name } : (job.printer ?? null);
  if (status === "printing") return { ...job, status, startedAt: at, finishedAt: null, printer };
  return { ...job, status, finishedAt: at, printer };
}

/** Who printed it, or is printing it, when that's someone other than its writer `ownerId`; null otherwise. Only their
 *  id and name: the job is the writer's to fill, so a picture link in it could send the reader's browser anywhere. */
export function printedBy(job, ownerId) {
  if (job.status === "queued" || !job.printer || job.printer.id === ownerId) return null;
  return { id: job.printer.id, name: job.printer.name };
}

/** What a helper's move tells the job's writer, as a notification: printed or failed, nothing else. */
export function notifyFor(job, status) {
  if (status === "printed") return { key: "notify.printed", values: { name: notifyName(job.name) }, tone: "success" };
  if (status === "failed") return { key: "notify.failed", values: { name: notifyName(job.name) }, tone: "error" };
  return undefined;
}

/** A model's name as a notification takes it, 200 characters at most, so a longer one can't stop the change saving. */
function notifyName(name) {
  if (name.length <= NOTIFY_TEXT) return name;
  const cut = name.slice(0, NOTIFY_TEXT - 1);
  // Not half of a character that takes two.
  return `${/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut}…`;
}

/** When its status last changed. */
export function statusDate(job) {
  return job.finishedAt ?? job.startedAt ?? job.queuedAt;
}

/** A card's date: always the day, never a bare time, with the year when it isn't this one; in full for its tooltip. */
export function cardDate(iso, language, now = new Date()) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return { text: "", full: "" };
  const year = at.getFullYear() === now.getFullYear() ? undefined : "numeric";
  return {
    text: at.toLocaleDateString(language, { day: "numeric", month: "short", year }),
    full: at.toLocaleString(language, { dateStyle: "long", timeStyle: "short" }),
  };
}

// Which of a person's jobs on a model their chip shows: one printing, then one queued, then the latest finished.
const RANK = { printing: 0, queued: 1, printed: 2, failed: 2 };

/** What a model's page shows for a person's jobs on it, or null for none: with who printed it, where that's someone
 *  else than its writer `ownerId` (`by`, a name, and a label saying "you" where it's the reader, `viewerId`). */
export function summaryOf(jobs, ownerId = null, viewerId = null) {
  if (!jobs.length) return null;
  const [shown] = jobs.toSorted(
    (a, b) => RANK[a.status] - RANK[b.status] || statusDate(b).localeCompare(statusDate(a)),
  );
  const printer = ownerId ? printedBy(shown, ownerId) : null;
  const byYou = Boolean(printer && viewerId && printer.id === viewerId);
  return {
    label: printer ? `part.${shown.status}By${byYou ? "You" : ""}` : `status.${shown.status}`,
    tone: TONES[shown.status],
    date: statusDate(shown),
    by: printer ? printer.name : null,
  };
}

/** A model page's chips: each person with jobs on the model, or on a copy of it, once with what their jobs come to; the
 *  user first, then by name. `viewerId`, the reader, so a print of theirs reads as theirs. */
export function chipsOf(entries, viewerId = null) {
  const byPerson = new Map();
  for (const entry of entries) {
    if (!entry.key.startsWith(JOB) || !isJob(entry.value)) continue;
    const id = entry.user?.id ?? (entry.mine ? "me" : "someone");
    const person = byPerson.get(id) ?? { user: entry.user, mine: entry.mine, jobs: [] };
    person.jobs.push(entry.value);
    byPerson.set(id, person);
  }
  return [...byPerson.values()]
    .map(({ user, mine, jobs }) => ({ user, mine, summary: summaryOf(jobs, user?.id ?? null, viewerId) }))
    .toSorted((a, b) => Number(b.mine) - Number(a.mine) || (a.user?.name ?? "").localeCompare(b.user?.name ?? ""));
}

function queuePosition(entry) {
  const order = entry.value.queueOrder;
  const placed = typeof order?.date === "string" && typeof order.index === "string" && /^\d+$/.test(order.index);
  // Equal dates and simultaneous moves still have a stable order. The final nonzero digit leaves room to insert
  // before any position, even when its index starts with several zeroes.
  const id = `${entry.user?.id ?? ""}/${entry.key}`;
  const tie = id
    .split("")
    .map((char) => String(char.charCodeAt(0)).padStart(5, "0"))
    .join("");
  return { date: placed ? order.date : entry.value.queuedAt, index: `${placed ? order.index : "5"}${tie}1` };
}

// Decimal strings compared as text. Extend the index when two neighbours leave no gap at the current digit.
function indexBetween(after, before) {
  let index = "";
  for (let i = 0; ; i++) {
    const low = Number(after[i] ?? "0");
    const high = before ? Number(before[i] ?? "0") : 10;
    if (high - low > 1) return index + Math.floor((low + high) / 2);
    index += low;
    if (low < high) before = "";
  }
}

/** A position before `next`, or at the end when dropped after every card. A move updates just one owner's job. */
export function queueOrderAt(queue, entry, next) {
  const at = next ? queue.indexOf(next) : queue.length;
  const previous = queue[at - 1];
  if (at < 0 || entry === next || entry === previous || (!previous && !next)) return null;
  const upper = next && queuePosition(next);
  const lower = previous && queuePosition(previous);
  const date = upper?.date ?? lower.date;
  if (lower?.date === date && lower.index === upper?.index) return null;
  return { date, index: indexBetween(lower?.date === date ? lower.index : "", upper?.index ?? "") };
}

/** The queue follows the added date until cards are moved. Other columns show the latest status changes first. */
export function columns(entries, who = null) {
  const jobs = entries.filter((entry) => entry.key.startsWith(JOB) && isJob(entry.value));
  const mine = who ? jobs.filter((entry) => entry.user?.id === who) : jobs;
  return Object.fromEntries(
    STATUSES.map((status) => {
      const here = mine.filter((entry) => entry.value.status === status);
      if (status !== "queued")
        return [status, here.sort((a, b) => statusDate(b.value).localeCompare(statusDate(a.value)))];
      const ranked = here.map((entry) => ({ entry, ...queuePosition(entry) }));
      ranked.sort((a, b) => a.date.localeCompare(b.date) || (a.index < b.index ? -1 : Number(a.index > b.index)));
      return [status, ranked.map(({ entry }) => entry)];
    }),
  );
}

/** The people with jobs on the board, the user first, each once. */
export function people(entries) {
  const seen = new Map();
  for (const entry of entries) {
    if (!entry.user || !entry.key.startsWith(JOB) || seen.has(entry.user.id)) continue;
    seen.set(entry.user.id, { ...entry.user, mine: entry.mine });
  }
  return [...seen.values()].sort((a, b) => Number(b.mine) - Number(a.mine) || a.name.localeCompare(b.name));
}

/** Who already has the model waiting or printing: the others, and the user's own, from entries about it. */
export function clashes(entries) {
  const active = entries.filter(
    (entry) => entry.key.startsWith(JOB) && isJob(entry.value) && ACTIVE.has(entry.value.status),
  );
  return { others: active.filter((entry) => !entry.mine), mine: active.filter((entry) => entry.mine) };
}

/** A read of shared entries gives 5,000 at most, newest first. */
const PAGE = 5000;

/** Whether jobs may open their models to the people who see the queue: only once the user lets them print theirs, as
 *  `audience` says (read when not given), and while the instance's social features are on, which is what lets people
 *  see each other's models at all. Null when either couldn't be read: that's no choice, and changes no lending. A
 *  Thingport instance too old to say keeps them shut. */
export async function lendingOn(thingport, audience) {
  let chosen;
  try {
    chosen = await (audience ?? thingport.shared.audience());
  } catch {
    return null;
  }
  // Seeing only lends nothing, whatever social features say, even when they can't be read.
  if (chosen?.helpers !== true) return false;
  // The audience says itself whether its entries can open their models now, social features included, which
  // `social()` can't tell apart from off when its own read fails.
  if (typeof chosen.lendsModels === "boolean") return chosen.lendsModels;
  return socialOn(thingport);
}

/** Whether the instance's social features are on: off on a Thingport instance too old to say, null when it couldn't
 *  be read. */
export async function socialOn(thingport) {
  if (typeof thingport.social !== "function") return false;
  try {
    return Boolean((await thingport.social())?.enabled);
  } catch {
    return null;
  }
}

/** Saves `value` over `before`, the user's job `key` as the board last read or saved it (`{ value, lend, model }`),
 *  only if it's still that, its lending too: a change someone printing it made meanwhile, or a choice to stop lending
 *  saved on another board, isn't overwritten. It's saved with the model it's stored with (`model`, the entry's
 *  `modelId`), never one named in the value, which someone printing it can write; it lends that model while the job
 *  waits or prints once `lending` (`lendingOn`'s answer, or a promise of it) says, and is saved without one once it's
 *  gone. Gives back `{ lend, model }`, as saved, or null when the job changed meanwhile or is gone. */
export async function saveOver(shared, key, before, value, lending) {
  const previous = { key, store: "shared", value: before.value };
  // A Thingport instance too old to say whether it lends doesn't compare it, nor say what it's stored with.
  if (typeof before.lend === "boolean") previous.lend = before.lend;
  const model = before.model === undefined ? value?.modelId : before.model;
  const choice = await lending;
  // No choice read, as when the read failed: it lends as it did, until it's done.
  const lend = Boolean(model) && (choice === null ? Boolean(before.lend) : Boolean(choice)) && lends(value);
  const bare = async () =>
    (await shared.replace(previous, { key, store: "shared", value })) ? { lend: false, model: null } : null;
  if (!model) return bare();
  try {
    return (await shared.replace(previous, { key, store: "shared", value, model, lend })) ? { lend, model } : null;
  } catch (error) {
    if (!/no such model/i.test(error?.message ?? "")) throw error;
    return bare();
  }
}

/** The user's jobs whose models aren't lent as `lend`, the user's choice, says: while they wait or print, where it
 *  lets people print them. They're those saved before that choice, or before anyone could print them. */
export function relend(entries, lend) {
  return entries.filter(
    (entry) =>
      entry.mine &&
      typeof entry.lend === "boolean" &&
      // One saved without its model, gone since, has nothing to lend.
      entry.lend !== (lend && Boolean(entry.modelId) && lends(entry.value)),
  );
}

/** What a read of the board found, to tell whether the next finds anything new: each job, whose it is as shown, and
 *  whether the reader may change it, and which are on the model the board was opened from (`here`). */
export function boardSignature(entries, here) {
  return JSON.stringify([
    entries.map((entry) => [
      entry.user?.id,
      entry.user?.name,
      entry.user?.avatarUrl,
      entry.key,
      entry.value,
      entry.editable === true,
    ]),
    [...here],
  ]);
}

/** Everyone's jobs, or those on a model (`{ model }`), read on page by page, so an old one still queued can't fall
 *  off behind newer ones. */
export async function allJobs(shared, options = {}, page = PAGE) {
  let read = await shared.list({ ...options, prefix: JOB });
  const all = [...read];
  while (read.length >= page) {
    read = await shared.list({ ...options, prefix: JOB, before: read.at(-1).cursor });
    all.push(...read);
  }
  return all;
}

/** Their names, each once: "Dad", "Dad and Mum", "Dad, Mum and Ann". */
export function listNames(entries, and) {
  const names = [...new Set(entries.map((entry) => entry.user?.name).filter(Boolean))];
  if (names.length < 2) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} ${and} ${names.at(-1)}`;
}

/**
 * Runs each write after the ones queued under the same key before it, whether they worked or not, so two quick
 * changes to one entry are stored in the order they were made rather than the order their requests finish.
 */
export function writesInTurn() {
  const tails = new Map();
  return (key, write) => {
    const run = (tails.get(key) ?? Promise.resolve()).then(write);
    const tail = run.catch(() => undefined);
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return run;
  };
}
