// The window: the household's prints on a board, Queued, Printing, Printed and Failed, each person's own to drag
// within Queued and between columns, and those of people who let the reader print theirs; and a card at the end of
// Queued that adds models. Grid selections can add or remove jobs.

import {
  JOB,
  STATUSES,
  allJobs,
  boardSignature,
  cardDate,
  chipsOf,
  lendingOn,
  clashes,
  columns,
  isJob,
  lends,
  listNames,
  moved,
  newId,
  newJob,
  notifyFor,
  people,
  printedBy,
  queueOrderAt,
  relend,
  saveOver,
  socialOn,
  statusDate,
  theirChange,
  writesInTurn,
} from "./queue.js";

const ADD_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>';

const MORE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z"/></svg>';

const escapeHtml = (text) =>
  String(text ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );

/** A person's colour, from their id, so they look the same on every card. */
function personColour(id) {
  let hash = 0;
  for (const char of String(id)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `hsl(${hash % 360} 45% 45%)`;
}

function avatar(user) {
  const name = user?.name ?? "?";
  const style = `--pq-person: ${personColour(user?.id ?? name)}`;
  const inner = user?.avatarUrl
    ? `<img src="${escapeHtml(user.avatarUrl)}" alt="">`
    : escapeHtml(name.trim().slice(0, 1).toUpperCase() || "?");
  return `<span class="pq-av" style="${style}" aria-hidden="true">${inner}</span>`;
}

// Writes to one entry go one after another, so the last change made is the one stored.
const inTurn = writesInTurn();

// How long the board waits, after matching lending to the user's choice failed, before it tries on a read again.
const LEND_RETRY_MS = 2 * 60 * 1000;

/** A new job, saved with the model it's about, so others' copies of it find it; without, once that model is gone.
 *  It opens the model to whoever sees the queue, where `lending`. */
function saveJob(shared, key, job, lending = false) {
  return inTurn(key, async () => {
    try {
      await shared.set(key, job, { model: job.modelId, lend: lending === true && lends(job) });
    } catch (error) {
      if (!/no such model/i.test(error?.message ?? "")) throw error;
      await shared.set(key, job);
    }
  });
}

/** A change to someone else's job, as one they let print theirs: `theirChange`, kept only over what was last read, so
 *  a change of theirs meanwhile isn't overwritten. False when it was, or the job is gone. */
function saveTheirs(shared, entry, { previous, next }, notify) {
  return inTurn(`${entry.user.id}/${entry.key}`, () =>
    shared.replace(previous, next, { owner: entry.user.id, notify }),
  );
}

/** The jobs on a model and its copies, everyone's that reach the user; none for a model deleted since. */
async function jobsOn(shared, modelId) {
  try {
    return await allJobs(shared, { model: modelId });
  } catch (error) {
    if (/no such model/i.test(error?.message ?? "")) return [];
    throw error;
  }
}

/** The note a request goes with, asked in Thingport's dialog: "" for none, null when the user closed it. A Thingport
 *  instance without the dialog adds it without one. */
function askNote({ ui, t }, model) {
  if (typeof ui.prompt !== "function") return "";
  return ui.prompt({
    title: t("add.title"),
    model: model.id,
    label: t("add.noteLabel"),
    placeholder: t("add.notePlaceholder"),
    suggestions: [t("add.colour"), t("add.size"), t("add.filament"), t("add.copies")],
    confirmLabel: t("add.confirm"),
    skipLabel: t("add.skip"),
    maxLength: 2000,
  });
}

/** Whether to add `model` alongside the jobs on it waiting or printing, `others`' and the user's own: yes when there are
 *  none, otherwise the user's answer. */
async function addAnyway({ ui, t }, model, { others, mine }) {
  if (!others.length && !mine.length) return true;
  const printing = others.filter((entry) => entry.value.status === "printing");
  const title = printing.length
    ? t("dup.printing", { names: listNames(printing, t("and")) })
    : others.length
      ? t("dup.queued", { names: listNames(others, t("and")) })
      : t("dup.mine");
  const message = t(others.length ? "dup.message" : "dup.again", { name: model.name });
  return Boolean(await ui.confirm({ title, message, confirmLabel: t("dup.add") }));
}

/** Adds a model to the user's queue. `asking`, as for one model: a duplicate is asked about, and so is a note. */
async function addModel(thingport, modelId, asking) {
  const { models, shared } = thingport;
  const model = await models.get(modelId);
  const clashing = async () => clashes(await allJobs(shared, { model: model.id }));
  // Asked about before the note is written.
  const before = asking ? await clashing() : { others: [], mine: [] };
  if (!(await addAnyway(thingport, model, before))) return null;
  const note = asking ? await askNote(thingport, model) : "";
  if (note === null) return null;
  const lending = await lendingOn(thingport);
  // Looked at again once nothing else is waited for before it's saved: one queued or started meanwhile is asked about,
  // keeping the note, or skipped where nothing is asked; those asked about once aren't again.
  const known = new Set([...before.others, ...before.mine].map((entry) => `${entry.user?.id}/${entry.key}`));
  const now = await clashing();
  const isNew = (entry) => !known.has(`${entry.user?.id}/${entry.key}`);
  const fresh = { others: now.others.filter(isNew), mine: now.mine.filter(isNew) };
  if (fresh.others.length || fresh.mine.length) {
    if (!asking || !(await addAnyway(thingport, model, fresh))) return null;
  }
  await saveJob(shared, `${JOB}${newId()}`, newJob(model, new Date(), note), lending);
  return model;
}

function queueToast({ t, ui }, message, severity) {
  ui.toast(message, severity, { openWindow: t("toast.openQueue") });
}

async function applyBatch(items, change) {
  const result = { done: 0, skipped: 0, failed: 0, error: undefined };
  for (const item of items) {
    try {
      if (await change(item)) result.done++;
      else result.skipped++;
    } catch (error) {
      if (error?.name === "UnauthorizedError") throw error;
      result.failed++;
      result.error ??= error?.message || String(error);
    }
  }
  return result;
}

// `toast` without the board's button, for what's done on the board itself.
function reportBatch(thingport, { done, skipped, failed, error }, doneLabel, skippedLabel, toast = queueToast) {
  const { t } = thingport;
  const messages = [];
  if (done) messages.push(t(doneLabel, { count: done }));
  if (skipped) messages.push(t(skippedLabel, { count: skipped }));
  if (failed) messages.push(t("toast.bulkFailed", { count: failed, error }));
  if (messages.length) toast(thingport, messages.join(" · "), failed ? "error" : done ? "success" : "info");
}

/** Adds models in their order. Each duplicate check sees jobs saved earlier in the batch, including equivalent
 *  copies. */
function addModels(thingport, ids) {
  return applyBatch(new Set(ids), (id) => addModel(thingport, id, false));
}

async function addSelection(thingport) {
  reportBatch(
    thingport,
    await addModels(thingport, thingport.context.modelIds),
    "toast.bulkAdded",
    "toast.bulkSkipped",
  );
}

/** Models picked on the board: one is added as from its page, asking about a duplicate; several as from a grid. */
export async function addPicked(thingport) {
  const { t, ui } = thingport;
  const picked = await ui.pickModels({ title: t("add.title"), confirmLabel: t("add.confirm") });
  if (!picked.length) return false;
  const plain = ({ ui }, message, severity) => ui.toast(message, severity);
  if (picked.length === 1) {
    const model = await addModel(thingport, picked[0].id, true);
    if (model) plain(thingport, t("toast.queued", { name: model.name }), "success");
    return Boolean(model);
  }
  const result = await addModels(
    thingport,
    picked.map((model) => model.id),
  );
  reportBatch(thingport, result, "toast.bulkAdded", "toast.bulkSkipped", plain);
  return result.done > 0;
}

async function removeSelection(thingport) {
  const { context, shared, t, ui } = thingport;
  const waiting = new Map();
  for (const id of new Set(context.modelIds)) {
    for (const entry of clashes(await jobsOn(shared, id)).mine) {
      if (entry.value.status === "queued") waiting.set(entry.key, entry.value);
    }
  }
  if (!waiting.size) return queueToast(thingport, t("toast.bulkNothingToRemove"), "info");
  const sure = await ui.confirm({
    title: t("remove.bulkTitle"),
    message: t("remove.bulkMessage", { count: waiting.size }),
    confirmLabel: t("remove.confirm"),
    destructive: true,
  });
  if (!sure) return;

  // Delete only the value we showed in the confirmation, in case it starts printing while the dialog is open.
  const result = await applyBatch(waiting, ([key, value]) =>
    inTurn(key, () => shared.replace({ key, store: "shared", value }, null)),
  );
  reportBatch(thingport, result, "toast.bulkRemoved", "toast.bulkChanged");
}

export async function run(command, thingport) {
  if (command === "queue-selection") return addSelection(thingport);
  if (command === "remove-selection") return removeSelection(thingport);
  if (command !== "queue") return;
  const model = await addModel(thingport, thingport.context.modelId, true);
  if (model) queueToast(thingport, thingport.t("toast.queued", { name: model.name }), "success");
}

const TONE_COLOURS = {
  waiting: "var(--tp-info)",
  active: "var(--tp-warning)",
  done: "var(--tp-success)",
  failed: "var(--tp-error)",
};

const PART_CSS = `
.pqp{display:flex;flex-direction:column;gap:4px;font-family:var(--tp-font);color:var(--tp-text)}
.pqp-title{font-size:12px;color:var(--tp-text-muted)}
.pqp-chips{display:flex;flex-wrap:wrap;gap:6px}
.pqp-chip{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px 0 3px;border:1px solid var(--tp-divider);
  border-radius:13px;background:none;color:var(--tp-text);font:inherit;font-size:12.5px;line-height:1;cursor:pointer}
.pqp-chip:hover{background:color-mix(in srgb,var(--tp-text) 7%,transparent)}
.pqp-chip:focus-visible{outline:2px solid var(--tp-accent);outline-offset:2px}
.pqp-add{border-style:dashed;padding:0 10px 0 8px;color:var(--tp-text-muted)}
.pqp-dot{width:8px;height:8px;border-radius:50%;flex-shrink:0}
.pqp-skeleton{width:96px;height:26px;border-radius:13px;background:var(--tp-divider);animation:pqp-pulse 1s ease-in-out infinite alternate}
.pqp .pq-av{width:20px;height:20px;border-radius:50%;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;
  font-size:10px;font-weight:700;color:#fff;background:var(--pq-person);overflow:hidden}
.pqp .pq-av img{width:100%;height:100%;object-fit:cover}
@keyframes pqp-pulse{to{opacity:.45}}
@media (prefers-reduced-motion: reduce){.pqp-skeleton{animation:none}}
`;

/**
 * The part of a model's page: one chip per person with the model, or a copy of it, in their queue, showing where their
 * prints of it are; then one that adds it to the user's. A person's chip opens the board on the model.
 */
export function modelInfo(thingport) {
  const { root, shared, ui, t, language, context } = thingport;
  root.innerHTML = `<style>${PART_CSS}</style><div class="pqp"><span class="pqp-title"></span><div class="pqp-chips"><span class="pqp-skeleton"></span></div></div>`;
  root.querySelector(".pqp-title").textContent = t("part.title");
  const chips = root.querySelector(".pqp-chips");
  let reads = 0;
  let closed = false;

  const when = (iso) => {
    const at = new Date(iso);
    return Number.isNaN(at.getTime())
      ? ""
      : at.toLocaleString(language, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  };

  function chip(person) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pqp-chip";
    const name = person.mine ? t("board.you") : (person.user?.name ?? t("part.someone"));
    const status = t(person.summary.label, { name: person.summary.by ?? "" });
    const dot = TONE_COLOURS[person.summary.tone] ?? "var(--tp-text-muted)";
    button.innerHTML = `${avatar(person.user)}<span class="pqp-dot" style="background:${dot}"></span><span>${escapeHtml(status)}</span>`;
    const said = t("part.chip", { name, status, date: when(person.summary.date) });
    button.title = said;
    button.setAttribute("aria-label", said);
    button.addEventListener("click", () => ui.openWindow());
    return button;
  }

  // One add at a time, whichever button drew it: the chips are drawn again while it saves, and a second add then could
  // pass the duplicate check before the first is stored.
  let adding = false;

  function addButton() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pqp-chip pqp-add";
    button.textContent = `+ ${t("part.add")}`;
    button.disabled = adding;
    button.addEventListener("click", async () => {
      if (adding) return;
      adding = true;
      for (const other of chips.querySelectorAll(".pqp-add")) other.disabled = true;
      try {
        await run("queue", thingport);
      } catch (error) {
        ui.toast(t("toast.failed", { error: error?.message || String(error) }), "error");
      } finally {
        adding = false;
        for (const other of chips.querySelectorAll(".pqp-add")) other.disabled = false;
      }
    });
    return button;
  }

  // Chips from a read that worked are showing: a failed read after it leaves them be.
  let shown = false;
  let lastRead = 0;

  async function draw() {
    const read = ++reads;
    lastRead = Date.now();
    let entries;
    try {
      entries = await jobsOn(shared, context.modelId);
    } catch {
      // A read a later one has overtaken says nothing, failing or not.
      if (!closed && read === reads && !shown) chips.replaceChildren(addButton());
      return;
    }
    if (closed || read !== reads) return;
    shown = true;
    chips.replaceChildren(...chipsOf(entries, thingport.user?.id ?? null).map(chip), addButton());
  }

  // Others change their jobs in their own browsers, which tells this page nothing: it reads again on coming back to
  // it, once however many ways it says so.
  const back = () => {
    if (document.visibilityState === "visible" && Date.now() - lastRead > 1000) void draw();
  };
  document.addEventListener("visibilitychange", back);
  window.addEventListener("focus", back);
  const stop = shared.onChange(() => void draw());
  void draw();
  return () => {
    closed = true;
    stop();
    document.removeEventListener("visibilitychange", back);
    window.removeEventListener("focus", back);
  };
}

export default function mount(thingport) {
  const { root, shared, models, ui, t, labels, language, context } = thingport;
  const shell = root.querySelector(".pq");
  // The theme, for what the stylesheet draws apart in the dark one; the script runs again when it changes.
  shell.dataset.mode = thingport.theme?.mode ?? "light";
  const board = root.querySelector("#pq-board");
  const peopleBar = root.querySelector(".pq-people");
  const shareLabel = root.querySelector("#pq-share-label");

  let entries = null;
  let who = null;
  let here = new Set();
  let editing = null;
  // The note being written, kept apart from the textarea so drawing the board again doesn't lose it.
  let draft = "";
  let menu = null;
  // The card being dragged, by its writer and key: a key is its writer's own, so two people's can match.
  let dragKey = null;
  let dragWho = null;
  // Whether social features are on, as the board's last read found: someone else's job going back to the queue lends
  // its model again only then.
  let socialNow = false;
  // Notes whose save wasn't kept while another was being written, kept until opened again.
  const unsaved = new Map();
  // The latest note sent for each job: one whose save isn't kept comes back only while it's the latest.
  const sent = new Map();
  let scrolled = false;
  let closed = false;
  // Changes made here and saves of them still going: a read of the board one of them may postdate is dropped, as
  // it would put back what was there before, and made again once they're saved.
  let changes = 0;
  let saving = 0;
  let saveFailed = false;
  let readAgain = false;
  // Reads of the board started, so one that ends after a later one doesn't put back what that one replaced.
  let reads = 0;
  // What the last read found, so one that finds the same draws nothing again.
  let lastRead = null;
  // Cards drawn, by person, key and column: only a card new to its column comes in with an animation.
  let drawn = new Set();
  let drawing = new Set();
  // The user's jobs as stored, as far as the board knows: each change is saved onto this, so one still saving, which
  // may fail, isn't saved along with it.
  const stored = new Map();
  // The user's jobs being removed, which take no other change meanwhile, as it would be saved after and bring them back.
  const removing = new Set();
  // Each model's thumbnail and whether the user may open it, read as the user: the address carries their session,
  // so it's never stored in what's shared.
  const looks = new Map();
  // Models whose look-up failed for a while, as when offline, asked again on the board's next read.
  const missed = new Set();
  // Models the user couldn't open, as one not lent to them when looked up: asked again once a job lends it.
  const refused = new Set();
  // Counted up when a model's look-up is dropped, so one still going then doesn't count it refused or missed after.
  const dropped = new Map();
  const look = (modelId) => {
    if (!looks.has(modelId)) {
      const asked = dropped.get(modelId) ?? 0;
      looks.set(
        modelId,
        models.get(modelId).then(
          (model) => ({ thumbnail: model.thumbnail, readable: true }),
          (error) => {
            if ((dropped.get(modelId) ?? 0) === asked) {
              if (/no such model/i.test(error?.message ?? "")) refused.add(modelId);
              else missed.add(modelId);
            }
            return { thumbnail: null, readable: false };
          },
        ),
      );
    }
    return looks.get(modelId);
  };
  /** Drops what the board knows of whether the user can open `modelId`, a look-up still going included. */
  const forgetLook = (modelId) => {
    looks.delete(modelId);
    refused.delete(modelId);
    dropped.set(modelId, (dropped.get(modelId) ?? 0) + 1);
  };

  // `afterClose`: for what goes on once the board is closed, which the user still hears about.
  const safely =
    (fn, { afterClose = false } = {}) =>
    async (...args) => {
      try {
        await fn(...args);
      } catch (error) {
        if (!closed || afterClose) ui.toast(t("toast.failed", { error: error?.message || String(error) }), "error");
      }
    };

  async function load() {
    const at = changes;
    const read = ++reads;
    const [all, about, social] = await Promise.all([
      allJobs(shared),
      context.modelId ? allJobs(shared, { model: context.modelId }).catch(() => []) : [],
      socialOn(thingport),
    ]);
    if (closed || read !== reads) return;
    // Not under a drag, nor under the model picker, which hands focus back to the Add model button it opened from.
    if (dragKey || adding) {
      due = true;
      return;
    }
    if (saving || at !== changes) {
      readAgain = true;
      if (!saving) settled();
      return;
    }
    entries = all;
    socialNow = social === true;
    // A note being written on a job gone since closes, as it does where something else is under its key now.
    if (editing !== null && !all.some((entry) => entry.mine && entry.key === editing && isJob(entry.value)))
      editing = null;
    const relent = forgetLent(all);
    const retry = missed.size > 0 || relent;
    for (const modelId of missed) looks.delete(modelId);
    missed.clear();
    stored.clear();
    for (const entry of all)
      if (entry.mine) stored.set(entry.key, { value: entry.value, lend: entry.lend, model: entry.modelId });
    here = new Set(about.map((entry) => `${entry.user?.id}:${entry.key}`));
    const found = boardSignature(all, here);
    // Nothing new, and no thumbnail to ask for again: the board stays as it is, focus and all.
    if (found !== lastRead || retry) render();
    lastRead = found;
    // Lending as the user chose, whichever board chose it, and after a save of that refused.
    const lending = all.some(
      (entry) => entry.mine && typeof entry.lend === "boolean" && (entry.lend || lends(entry.value)),
    );
    if (lending && Date.now() >= lendPausedUntil) void lendAfterRead(all);
  }

  // The models others' jobs lent the user at the last read.
  let lentBefore = new Set();
  /** Forgets that the user couldn't open the models these jobs now lend, so their thumbnails and Open come back, and
   *  that they could open those others' jobs no longer lend, which may now be shut to them. True when it forgot any. */
  function forgetLent(jobs) {
    let any = false;
    const lentNow = new Set();
    for (const entry of jobs) {
      const modelId = entry.value?.modelId;
      if (entry.lend !== true) continue;
      if (!entry.mine) lentNow.add(modelId);
      if (refused.has(modelId)) {
        forgetLook(modelId);
        any = true;
      }
    }
    for (const modelId of lentBefore) {
      if (lentNow.has(modelId) || !looks.has(modelId)) continue;
      forgetLook(modelId);
      any = true;
    }
    lentBefore = lentNow;
    return any;
  }

  // Until when a read doesn't match lending to the user's choice: while one does, and for a while after one failed,
  // so a save the server keeps refusing isn't sent again on every read.
  let lendPausedUntil = 0;
  async function lendAfterRead(jobs) {
    lendPausedUntil = Number.POSITIVE_INFINITY;
    let failed = false;
    try {
      await lendAsChosen(jobs, lendingOn(thingport));
    } catch (error) {
      failed = true;
      if (!closed) ui.toast(t("toast.failed", { error: error?.message || String(error) }), "error");
    } finally {
      lendPausedUntil = failed ? Date.now() + LEND_RETRY_MS : 0;
    }
  }

  /** Saves the user's jobs again where their models aren't lent as `lending`, the user's choice, says: just chosen,
   *  chosen on another board, or saved before there was one. Nothing when the choice couldn't be read. Each goes over
   *  the job as `jobs` has it, with the choice as decided; one changed since is left to the read after. `finish`, for a
   *  choice made here: it goes on once the board is closed. */
  async function lendAsChosen(jobs, lending, finish = false) {
    const lend = await lending;
    if ((closed && !finish) || lend === null) return;
    const unmatched = relend(jobs, lend).filter((entry) => !removing.has(entry.key));
    if (!unmatched.length) return;
    await change(async () => {
      // Every save ends before the change does, so a refusal after a failure still reads the board again.
      const results = await Promise.allSettled(
        unmatched.map((entry) =>
          inTurn(entry.key, async () => {
            const read = { value: entry.value, lend: entry.lend, model: entry.modelId };
            const kept = await saveOver(shared, entry.key, read, read.value, lend);
            if (!kept) return void (readAgain = true);
            entry.lend = kept.lend;
            entry.modelId = kept.model;
            // What was saved: the job as read, a change made on the board meanwhile still to be saved over it.
            if (stored.has(entry.key)) stored.set(entry.key, { value: read.value, ...kept });
          }),
        ),
      );
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
    });
  }
  const refresh = safely(load);

  function renderPeople() {
    const everyone = people(entries ?? []);
    const chip = (id, label, user) =>
      `<button type="button" class="pq-chip${user ? "" : " pq-plain"}" data-who="${escapeHtml(id ?? "")}" aria-pressed="${who === id}">${user ? avatar(user) : ""}<span>${escapeHtml(label)}</span></button>`;
    peopleBar.innerHTML = [
      chip(null, t("board.everyone")),
      ...everyone.map((person) => chip(person.id, person.mine ? t("board.you") : person.name, person)),
    ].join("");
  }

  /** Who's printing it or printed it, as its band says; empty when that's whoever asked for it. */
  function printerLabel(entry) {
    const job = entry.value;
    const printer = printedBy(job, entry.user?.id ?? null);
    return printer
      ? t(`part.${job.status}By${printer.id === thingport.user?.id ? "You" : ""}`, { name: printer.name })
      : "";
  }

  function card(entry) {
    const job = entry.value;
    const li = document.createElement("li");
    const place = `${entry.user?.id}:${entry.key}:${job.status}`;
    const can = canChange(entry);
    li.className = `pq-card${entry.mine ? " pq-mine" : ""}${can ? " pq-can" : ""}${here.has(`${entry.user?.id}:${entry.key}`) ? " pq-here" : ""}${drawn.has(place) ? "" : " pq-new"}`;
    drawing.add(place);
    // A key is the writer's own, so two people's can match: a card is known by both.
    li.dataset.who = entry.user?.id ?? "";
    li.dataset.key = entry.key;
    li.dataset.status = job.status;
    const gone = entry.mine && removing.has(entry.key);
    if (gone) li.classList.add("pq-removing");
    li.draggable = can && !gone;
    const person = entry.mine ? t("board.you") : (entry.user?.name ?? "");
    const date = cardDate(statusDate(job), language);
    const editingThis = entry.mine && editing === entry.key;
    // Who's printing it, or printed it, when that's someone other than whoever asked for it.
    const printer = printedBy(job, entry.user?.id ?? null);
    const byLabel = printerLabel(entry);
    // Cut to fit on a narrow board: the whole of it on hover, and to a screen reader, which reads the text.
    const band = printer
      ? `<span class="pq-band" data-status="${job.status}" title="${escapeHtml(byLabel)}">${avatar(printer)}<span>${escapeHtml(byLabel)}</span></span>`
      : "";
    if (printer) li.classList.add("pq-banded");
    // Someone else's waiting request the user may print: one click starts it.
    const claim =
      can && !entry.mine && job.status === "queued" && !gone
        ? `<button type="button" class="pq-claim">${escapeHtml(t("claim"))}</button>`
        : "";
    li.innerHTML = `${band}
      <span class="pq-thumb" aria-hidden="true">${escapeHtml(job.name.trim().slice(0, 1).toUpperCase())}</span>
      <span class="pq-body">
        <span class="pq-name" title="${escapeHtml(job.name)}">${escapeHtml(job.name)}</span>
        <span class="pq-meta">${avatar(entry.user)}<span>${escapeHtml(person)} · <time datetime="${escapeHtml(statusDate(job))}" title="${escapeHtml(date.full)}">${escapeHtml(date.text)}</time></span></span>
        ${
          editingThis
            ? `<span class="pq-edit"><textarea aria-label="${escapeHtml(t("note.label"))}" placeholder="${escapeHtml(t("note.placeholder"))}" maxlength="2000">${escapeHtml(draft)}</textarea><div><button type="button" class="pq-cancel">${escapeHtml(t("note.cancel"))}</button><button type="button" class="pq-save">${escapeHtml(t("note.save"))}</button></div></span>`
            : job.note
              ? `<span class="pq-note">${escapeHtml(job.note)}</span>`
              : ""
        }
        ${claim}
      </span>
      <button type="button" class="pq-more" aria-haspopup="menu" aria-label="${escapeHtml(t("card.more", { name: job.name }))}">${MORE_ICON}</button>`;
    void look(job.modelId).then(({ thumbnail }) => {
      if (!thumbnail || closed) return;
      const box = li.querySelector(".pq-thumb");
      const img = new Image();
      img.alt = "";
      img.onload = () => box.replaceChildren(img);
      img.src = thumbnail;
    });
    if (editingThis) queueMicrotask(() => li.querySelector("textarea")?.focus());
    return li;
  }

  function render() {
    // Not under a drag, which would lose the card being dragged and the end of the drag with it: drawn once it ends.
    if (dragKey) {
      due = true;
      return;
    }
    renderPeople();
    if (entries === null) {
      for (const list of board.querySelectorAll(".pq-list")) list.innerHTML = '<li class="pq-skeleton"></li>'.repeat(2);
      return;
    }
    const cols = columns(entries, who);
    // A card's button that had focus has it again in the card drawn for it, so a keyboard user isn't sent back.
    const focused = board.contains(document.activeElement) ? document.activeElement : null;
    const focusedCard = focused?.closest(".pq-card");
    const focusedClass = focused?.classList[0];
    const focusedAdd = focused?.classList.contains("pq-add");
    drawing = new Set();
    // Adding is to the user's own queue, so it's offered on theirs and on everyone's, not on someone else's.
    const canAdd = who === null || who === thingport.user?.id;
    for (const col of board.querySelectorAll(".pq-col")) {
      const status = col.dataset.status;
      const jobs = cols[status];
      col.querySelector(".pq-count").textContent = jobs.length ? String(jobs.length) : "";
      const list = col.querySelector(".pq-list");
      list.replaceChildren(...jobs.map(card));
      if (status === "queued" && canAdd) list.append(addCard());
      else if (!jobs.length) list.innerHTML = `<li class="pq-none">${escapeHtml(t("board.none"))}</li>`;
    }
    drawn = drawing;
    if (focusedAdd) board.querySelector(".pq-add")?.focus();
    if (focusedCard && !focusedCard.isConnected && focusedClass !== undefined) {
      const again = board.querySelector(
        `.pq-card[data-who="${CSS.escape(focusedCard.dataset.who)}"][data-key="${CSS.escape(focusedCard.dataset.key)}"]`,
      );
      (focused === focusedCard ? again : again?.querySelector(`.${CSS.escape(focusedClass)}`))?.focus();
    }
    // Opened from a model's page: its cards are outlined, and the first is scrolled to once.
    const first = board.querySelector(".pq-here");
    if (first && !scrolled) {
      scrolled = true;
      first.scrollIntoView({ block: "nearest" });
    }
  }

  function addCard() {
    const li = document.createElement("li");
    li.className = "pq-add-card";
    li.innerHTML = `<button type="button" class="pq-add">${ADD_ICON}<span>${escapeHtml(t("add.card"))}</span></button>`;
    return li;
  }

  // One pick at a time: a second could pass the duplicate check before the first's jobs are stored. The board is read
  // again once it's done, never while the picker is open.
  let adding = false;
  const pickAndAdd = safely(async () => {
    if (adding) return;
    adding = true;
    try {
      if (await addPicked(thingport)) due = true;
    } finally {
      adding = false;
      if (due) refreshWhenIdle();
    }
  });

  /** Whether the user may change a job: their own, or one whose writer lets them print theirs. A Thingport instance too
   *  old to say lets them change only their own. */
  const canChange = (entry) => entry.mine || entry.editable === true;
  const whoOf = (entry) => entry.user?.id ?? "";

  /** One of the user's own cards, by key, that can still be changed. */
  const findMine = (key) => entries?.find((entry) => entry.mine && entry.key === key && !removing.has(key));

  /** A card the user may change, by its writer and key, that can still be changed. */
  const find = (who, key) =>
    entries?.find(
      (entry) => whoOf(entry) === who && entry.key === key && canChange(entry) && !(entry.mine && removing.has(key)),
    );

  /** Once no save is going: the board is read again after a failed one, or a read dropped while they went. */
  function settled() {
    if (!saveFailed && !readAgain) return;
    saveFailed = false;
    readAgain = false;
    void refresh();
  }

  /** Counts a change made here while `write` stores it. Gives back what `write` does. */
  async function change(write) {
    // The board no longer shows what was last read, so the next read draws it, even one that finds the same.
    lastRead = null;
    changes += 1;
    saving += 1;
    try {
      return await write();
    } catch (error) {
      saveFailed = true;
      throw error;
    } finally {
      saving -= 1;
      changes += 1;
      if (!saving) settled();
    }
  }

  /** Changes someone else's job on the board at once, and saves it over what was read, telling its writer `notify`;
   *  when that fails, or they changed it meanwhile, the board goes back and reads again. */
  const keepTheirs = (entry, edit, notify) => {
    const before = { value: entry.value, lend: entry.lend };
    // Letting the reader print theirs is the writer's choice to lend while a job waits or prints.
    const mayLend = entry.editable === true && Boolean(entry.modelId) && socialNow;
    const replacing = theirChange(entry.key, before, edit(before.value), mayLend);
    const after = replacing.next.value;
    entry.value = after;
    entry.lend = replacing.next.lend;
    render();
    return change(async () => {
      let saved = false;
      try {
        saved = await saveTheirs(shared, entry, replacing, notify);
      } finally {
        if (!saved && entry.value === after) {
          entry.value = before.value;
          entry.lend = before.lend;
          render();
        }
      }
      if (saved) {
        // Lent, as on its way back to the queue, the model the reader couldn't open may open now, even where a
        // look-up of it was still going; no longer lent, as once printed, it may be shut to them now.
        if (replacing.next.lend !== Boolean(before.lend)) {
          forgetLook(after.modelId);
          render();
        }
        return true;
      }
      readAgain = true;
      ui.toast(t("toast.stale"), "info");
      return false;
    });
  };

  /** Changes a job on the board at once, and saves `edit` made to what's stored when its turn comes, kept only over
   *  that, so a change someone printing it made meanwhile isn't overwritten. When that fails, or it was changed, the
   *  board goes back to what it showed before, and reads again when it was. Someone else's goes as `keepTheirs`,
   *  telling them `notify`. True when saved. */
  const keep = (entry, edit, notify) => {
    if (!entry.mine) return keepTheirs(entry, edit, notify);
    const before = entry.value;
    const after = edit(before);
    entry.value = after;
    render();
    return change(async () => {
      let saved = false;
      try {
        saved = await inTurn(entry.key, async () => {
          const from = stored.get(entry.key) ?? { value: before, lend: entry.lend, model: entry.modelId };
          const value = edit(from.value);
          // Whether it lends is asked as it's saved, so a choice made since, on any board, is the one followed.
          const kept = await saveOver(shared, entry.key, from, value, lendingOn(thingport));
          if (!kept) return false;
          stored.set(entry.key, { value, ...kept });
          entry.lend = kept.lend;
          entry.modelId = kept.model;
          return true;
        });
      } finally {
        // Unless a later change has taken its place, which is saved after it.
        if (!saved && entry.value === after) {
          entry.value = before;
          render();
        }
      }
      if (saved) return true;
      readAgain = true;
      ui.toast(t("toast.stale"), "info");
      return false;
    });
  };

  // Whoever moves a job to Printing, Printed or Failed is the one printing it.
  const me = () => (thingport.user ? { id: thingport.user.id, name: thingport.user.name } : null);

  const move = safely(async (whose, key, status) => {
    const entry = find(whose, key);
    if (!entry || entry.value.status === status) return;
    const at = new Date();
    const notify = entry.mine ? undefined : notifyFor(entry.value, status);
    await keep(entry, (job) => moved(job, status, at, me()), notify);
  });

  const visibleQueue = () =>
    columns(entries ?? [], who).queued.filter((entry) => !entry.mine || !removing.has(entry.key));

  async function placeInQueue(entry, queue, next) {
    if (entry.value.status !== "queued" && !next) return move(whoOf(entry), entry.key, "queued");
    const queueOrder = queueOrderAt(queue, entry, next);
    if (!queueOrder) return;
    const at = new Date();
    await keep(entry, (job) => ({ ...(job.status === "queued" ? job : moved(job, "queued", at)), queueOrder }));
  }

  const dropInQueue = safely(async (whose, key, nextCard) => {
    const entry = find(whose, key);
    if (!entry) return;
    const queue = visibleQueue();
    const next = nextCard && queue.find((job) => job.key === nextCard.key && (job.user?.id ?? "") === nextCard.who);
    if (!nextCard || next) await placeInQueue(entry, queue, next);
  });

  const nudge = safely(async (whose, key, direction) => {
    const entry = find(whose, key);
    const queue = visibleQueue();
    const index = queue.indexOf(entry);
    if (index < 0 || !queue[index + direction]) return;
    await placeInQueue(entry, queue, queue[index + (direction < 0 ? -1 : 2)]);
  });

  const remove = safely(async (key) => {
    const entry = findMine(key);
    if (!entry) return;
    // As the card showed it when asked: a save of it going back meanwhile leaves something else, which stays.
    const shown = entry.value;
    const sure = await ui.confirm({
      title: t("remove.title"),
      message: t("remove.message", { name: entry.value.name }),
      confirmLabel: t("remove.confirm"),
      destructive: true,
    });
    if (!sure || removing.has(key)) return;
    removing.add(key);
    render();
    // Only the job asked about: one a helper started, finished or moved while the question was open stays, and the
    // board reads again to show it.
    let gone = false;
    try {
      gone = await change(async () => {
        const done = await inTurn(key, () => shared.replace({ key, store: "shared", value: shown }, null));
        if (!done) readAgain = true;
        return done;
      });
    } catch (error) {
      removing.delete(key);
      render();
      throw error;
    }
    removing.delete(key);
    if (!gone) {
      render();
      return void ui.toast(t("toast.stale"), "info");
    }
    stored.delete(key);
    // By key: the board may have been read again while the question was open.
    entries = entries.filter((other) => !(other.mine && other.key === key));
    render();
  });

  const saveNote = safely(async (key, note) => {
    const entry = findMine(key);
    if (!entry) return endEdit();
    editing = null;
    const mark = {};
    sent.set(key, mark);
    const saved = keep(entry, (job) => ({ ...job, note: note.trim() }));
    if (due) refreshWhenIdle();
    let kept = false;
    try {
      kept = await saved;
    } finally {
      if (sent.get(key) === mark) {
        sent.delete(key);
        if (!kept) bringBack(key, note);
      }
    }
  });

  /** A note whose save wasn't kept opens again as written, on the job as it is now. While another note is open, or
   *  the board shows someone else's prints, it's kept for when it's next opened; while this one is, what's being
   *  written there stays. */
  function bringBack(key, note) {
    // Not for a job gone since, which has no card to write it on, nor where something else is under its key now.
    if (editing === key || !isJob(findMine(key)?.value)) return;
    const hidden = who !== null && who !== thingport.user?.id;
    if (editing !== null || hidden) return void unsaved.set(key, note);
    editing = key;
    draft = note;
    render();
  }

  function closeMenu({ restore = false } = {}) {
    if (!menu) return;
    const { element, opener } = menu;
    element.remove();
    menu = null;
    if (restore) opener?.focus();
  }

  // Menus asked for: only the latest opens, once its model is looked up.
  let menus = 0;
  async function openMenu(who, key, opener) {
    closeMenu();
    const asked = ++menus;
    const entry = entries?.find((other) => other.key === key && (other.user?.id ?? "") === who);
    if (!entry) return;
    const modelId = entry.value.modelId;
    // Looked up again while it's dropped as it goes, as when a save lent the model meanwhile: what it says now.
    let readable;
    for (;;) {
      const drops = dropped.get(modelId) ?? 0;
      ({ readable } = await look(modelId));
      if (closed || asked !== menus) return;
      if ((dropped.get(modelId) ?? 0) === drops) break;
    }
    // The card's button as it is now: a redraw while the model was looked up replaces it.
    const button = opener?.isConnected
      ? opener
      : board.querySelector(`.pq-card[data-who="${CSS.escape(who)}"][data-key="${CSS.escape(key)}"] .pq-more`);
    if (!button) return;
    const own = entry.mine && !removing.has(key);
    // Someone else's the user may print: moved like their own, but its note and whether it stays are its writer's.
    const helping = !entry.mine && canChange(entry);
    const items = [];
    if (own || helping) {
      if (entry.value.status === "queued") {
        const queue = visibleQueue();
        const at = queue.indexOf(entry);
        if (at > 0) items.push({ label: t("order.up"), act: () => nudge(who, key, -1) });
        if (at >= 0 && at < queue.length - 1) items.push({ label: t("order.down"), act: () => nudge(who, key, 1) });
      }
      for (const status of STATUSES)
        if (status !== entry.value.status)
          items.push({ label: t(`move.${status}`), act: () => move(who, key, status) });
    }
    if (own) {
      items.push({
        label: t("note.edit"),
        act: () => {
          editing = key;
          draft = unsaved.get(key) ?? entry.value.note;
          unsaved.delete(key);
          render();
        },
      });
    }
    if (readable) items.push({ label: t("card.open"), act: () => ui.openModel(entry.value.modelId) });
    if (own) items.push("hr", { label: t("remove.confirm"), act: () => remove(key), danger: true });
    if (!items.length) return;
    const element = document.createElement("div");
    element.className = "pq-menu";
    element.setAttribute("role", "menu");
    // The band's whole label, which a narrow card cuts, for whoever can't hover it; a screen reader reads the band.
    const by = printerLabel(entry);
    if (by) {
      const head = document.createElement("div");
      head.className = "pq-menu-head";
      head.setAttribute("aria-hidden", "true");
      head.textContent = by;
      element.append(head, document.createElement("hr"));
    }
    for (const item of items) {
      if (item === "hr") {
        element.append(document.createElement("hr"));
        continue;
      }
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.textContent = item.label;
      if (item.danger) button.className = "pq-danger";
      button.addEventListener("click", () => {
        closeMenu({ restore: true });
        item.act();
      });
      element.append(button);
    }
    shell.append(element);
    const box = button.getBoundingClientRect();
    const frame = shell.getBoundingClientRect();
    const left = Math.min(box.right - frame.left - element.offsetWidth, frame.width - element.offsetWidth - 8);
    element.style.left = `${Math.max(8, left)}px`;
    // Below the card, or above it where it fits only there or there's more room; scrolling where it fits neither.
    const below = frame.bottom - box.bottom - 12;
    const above = box.top - frame.top - 12;
    const up = element.offsetHeight > below && above > below;
    element.style.maxHeight = `${Math.max(96, up ? above : below)}px`;
    element.style.top = `${up ? box.top - frame.top - 4 - element.offsetHeight : box.bottom - frame.top + 4}px`;
    menu = { element, opener: button };
    element.querySelector("button")?.focus();
  }

  // The bar: whose prints, and whom the user's reach.
  peopleBar.addEventListener("click", (event) => {
    const button = event.target.closest("[data-who]");
    if (!button) return;
    who = button.dataset.who || null;
    render();
  });

  const showAudience = (chosen) => {
    const helped = chosen.helpers === true;
    shareLabel.textContent = chosen.everyone
      ? t(helped ? "share.everyoneHelp" : "share.everyone")
      : chosen.people.length
        ? t(helped ? "share.peopleHelp" : "share.people", { count: chosen.people.length })
        : t("share.onlyYou");
  };
  root.querySelector("#pq-share").addEventListener(
    "click",
    safely(
      async () => {
        // The dialog's own hint says what helpers may do, models included, from what it reads as it opens.
        const chosen = await shared.share({ see: t("share.see"), help: t("share.help") });
        if (!chosen) return;
        showAudience(chosen);
        // Letting them print the user's jobs opens the models of those waiting or printing, and seeing only shuts them:
        // all the user's jobs as stored now, those added on another device since too, read once more when that fails.
        // Failing again, those the board read go now, and the user is told the rest wait for the board's next read. The
        // choice is read again once they're in, as another board may have made a newer one; the one made here when that
        // can't be read. It all goes on, and is told of, if the board is closed meanwhile.
        const read = await allJobs(shared)
          .catch(() => allJobs(shared))
          .catch(() => null);
        const now = lendingOn(thingport).then((choice) => (choice === null ? lendingOn(thingport, chosen) : choice));
        try {
          await lendAsChosen(read ?? entries ?? [], now, true);
        } finally {
          if (read === null) {
            ui.toast(t("toast.unread"), "warning");
            if (!closed) readAgain = true;
            if (!saving) settled();
          }
        }
      },
      { afterClose: true },
    ),
  );

  // The cards: their menus, notes, and dragging the user's own within the queue or between columns.
  board.addEventListener("click", (event) => {
    if (event.target.closest(".pq-add")) return void pickAndAdd();
    const li = event.target.closest(".pq-card");
    if (!li) return;
    if (event.target.closest(".pq-claim")) return void move(li.dataset.who, li.dataset.key, "printing");
    if (event.target.closest(".pq-more"))
      return void openMenu(li.dataset.who, li.dataset.key, event.target.closest(".pq-more"));
    if (event.target.closest(".pq-save")) return void saveNote(li.dataset.key, li.querySelector("textarea").value);
    if (event.target.closest(".pq-cancel")) endEdit();
  });
  board.addEventListener("input", (event) => {
    if (event.target.matches(".pq-edit textarea")) draft = event.target.value;
  });
  board.addEventListener("dragstart", (event) => {
    const li = event.target.closest(".pq-card.pq-can");
    if (!li) return;
    dragKey = li.dataset.key;
    dragWho = li.dataset.who;
    li.classList.add("pq-dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", dragKey);
  });
  function clearDrop() {
    for (const col of board.querySelectorAll(".pq-over")) col.classList.remove("pq-over");
    board.querySelector("[data-pq-drop]")?.removeAttribute("data-pq-drop");
  }

  function finishDrag() {
    dragKey = null;
    dragWho = null;
    board.querySelector(".pq-dragging")?.classList.remove("pq-dragging");
    clearDrop();
    if (due) refreshWhenIdle();
  }

  function queueDrop(col, y) {
    const cards = [...col.querySelectorAll(".pq-card:not(.pq-dragging, .pq-removing)")];
    const next = cards.find((card) => {
      const rect = card.getBoundingClientRect();
      return y < rect.top + rect.height / 2;
    });
    return { next, marker: next ?? cards.at(-1) };
  }

  board.addEventListener("dragend", finishDrag);
  board.addEventListener("dragover", (event) => {
    const col = event.target.closest(".pq-col");
    if (!col || !dragKey) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    clearDrop();
    col.classList.add("pq-over");
    if (col.dataset.status === "queued") {
      const { next, marker } = queueDrop(col, event.clientY);
      if (marker) marker.dataset.pqDrop = next ? "before" : "after";
    }
  });
  board.addEventListener("dragleave", (event) => {
    const col = event.target.closest(".pq-col");
    if (col?.classList.contains("pq-over") && !col.contains(event.relatedTarget)) clearDrop();
  });
  board.addEventListener("drop", (event) => {
    const col = event.target.closest(".pq-col");
    if (!col || !dragKey) return;
    event.preventDefault();
    const key = dragKey;
    const whose = dragWho;
    const status = col.dataset.status;
    const target = status === "queued" ? queueDrop(col, event.clientY).next?.dataset : null;
    finishDrag();
    if (status === "queued") dropInQueue(whose, key, target);
    else move(whose, key, status);
  });

  const onOutside = (event) => {
    if (menu && !menu.element.contains(event.target) && !menu.opener.contains(event.target)) closeMenu();
  };
  const onKey = (event) => {
    if (event.key === "Escape" && menu) {
      event.preventDefault();
      event.stopPropagation();
      closeMenu({ restore: true });
    }
  };
  document.addEventListener("pointerdown", onOutside, true);
  shell.addEventListener("keydown", onKey);

  // Others' changes show up while it's open: now and then, and on coming back to the window. Not in the middle of
  // writing a note, using a menu or dragging; a refresh due then comes once the note is done.
  let due = false;
  const refreshWhenIdle = () => {
    due = Boolean(menu || editing || dragKey || adding);
    if (!due) void refresh();
  };
  function endEdit() {
    editing = null;
    render();
    if (due) refreshWhenIdle();
  }
  const timer = setInterval(refreshWhenIdle, 30000);
  window.addEventListener("focus", refreshWhenIdle);

  labels();
  render();
  void refresh();
  void safely(async () => showAudience(await shared.audience()))();

  return () => {
    closed = true;
    closeMenu();
    clearInterval(timer);
    window.removeEventListener("focus", refreshWhenIdle);
    document.removeEventListener("pointerdown", onOutside, true);
    shell.removeEventListener("keydown", onKey);
  };
}
