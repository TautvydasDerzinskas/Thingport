// Tests for queue.js. Run from the tool's folder: node source/test_queue.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allJobs,
  boardSignature,
  cardDate,
  chipsOf,
  clashes,
  columns,
  isJob,
  lendingOn,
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
  summaryOf,
  theirChange,
  writesInTurn,
} from "./queue.js";
import { addPicked, run } from "./ui.js";

const dad = { id: "dad", name: "Dad", avatarUrl: null };
const mum = { id: "mum", name: "Mum", avatarUrl: null };
const me = { id: "me", name: "Ann", avatarUrl: null };
const at = (day, hour = 12) => new Date(Date.UTC(2026, 10, day, hour));
const model = { id: "m1", name: "Bracket" };

function entry(key, user, job, mine = false) {
  return { key, user, mine, value: job, info: null, modelId: job.modelId, updatedAt: job.queuedAt };
}

test("a new job waits in the queue", () => {
  const job = newJob(model, at(1));
  assert.deepEqual(job, {
    status: "queued",
    modelId: "m1",
    name: "Bracket",
    note: "",
    queuedAt: "2026-11-01T12:00:00.000Z",
    startedAt: null,
    finishedAt: null,
  });
  assert.ok(isJob(job));
  assert.ok(!isJob({ status: "lost", name: "x" }));
  assert.ok(!isJob("job"));
  // Anyone can share anything under a job's key: one missing what the board sorts by isn't one.
  assert.ok(!isJob({ status: "queued", name: "Bad" }));
  assert.ok(!isJob({ ...job, startedAt: 5 }));
});

test("moving a job keeps the times its status has", () => {
  const queued = newJob(model, at(1));
  const printing = moved(queued, "printing", at(2));
  assert.equal(printing.startedAt, "2026-11-02T12:00:00.000Z");
  const printed = moved(printing, "printed", at(3));
  assert.equal(printed.finishedAt, "2026-11-03T12:00:00.000Z");
  assert.equal(printed.startedAt, printing.startedAt);
  const again = moved(printed, "queued", at(4));
  assert.equal(again.startedAt, null);
  assert.equal(again.finishedAt, null);
  // Back at the end of the queue, as though queued then.
  assert.equal(again.queuedAt, "2026-11-04T12:00:00.000Z");
});

test("a card shows its day, even today, with the year only when it isn't this one", () => {
  // In local time, as the card shows it.
  const local = (year, day, hour) => new Date(year, 10, day, hour).toISOString();
  const now = new Date(2026, 10, 2, 15);
  const today = cardDate(local(2026, 2, 9), "en", now);
  assert.equal(today.text, "Nov 2");
  assert.match(today.full, /November 2, 2026/);
  assert.equal(cardDate(local(2026, 1, 12), "en", now).text, "Nov 1");
  assert.equal(cardDate(local(2025, 1, 12), "en", now).text, "Nov 1, 2025");
  assert.deepEqual(cardDate("not a date", "en", now), { text: "", full: "" });
});

test("a person's chip shows a print happening, then one waiting, then the latest finished", () => {
  const queued = newJob(model, at(1));
  const printed = moved(moved(newJob(model, at(1)), "printing", at(2)), "printed", at(3));
  const failed = moved(newJob(model, at(1)), "failed", at(5));
  assert.equal(summaryOf([]), null);
  assert.deepEqual(summaryOf([printed, queued]), {
    label: "status.queued",
    tone: "waiting",
    date: "2026-11-01T12:00:00.000Z",
    by: null,
  });
  assert.equal(summaryOf([printed, queued, moved(queued, "printing", at(6))]).label, "status.printing");
  assert.equal(summaryOf([printed, failed]).label, "status.failed");
});

test("the board sorts each column, the queue oldest first and the rest newest first", () => {
  const entries = [
    entry("job:b", dad, newJob(model, at(3))),
    entry("job:a", me, newJob(model, at(1)), true),
    entry("job:c", dad, moved(newJob(model, at(1)), "printed", at(2))),
    entry("job:d", mum, moved(newJob(model, at(1)), "printed", at(4))),
    entry("about:m1", me, { jobs: 1 }, true),
  ];
  const cols = columns(entries);
  assert.deepEqual(
    cols.queued.map((e) => e.key),
    ["job:a", "job:b"],
  );
  assert.deepEqual(
    cols.printed.map((e) => e.key),
    ["job:d", "job:c"],
  );
  assert.deepEqual(cols.printing, []);
  assert.deepEqual(
    columns(entries, "dad").printed.map((e) => e.key),
    ["job:c"],
  );
  assert.deepEqual(
    people(entries).map((p) => p.id),
    ["me", "dad", "mum"],
  );
});

test("manual moves preserve the added dates and new or requeued jobs go to the end", () => {
  const first = entry("job:1", me, newJob(model, at(1)), true);
  const other = entry("job:2", dad, newJob(model, at(2)));
  const third = entry("job:3", me, newJob(model, at(3)), true);
  const entries = [third, other, first];
  const ordered = (who) => columns(entries, who).queued;
  const reorder = (entry, next) => {
    const queueOrder = queueOrderAt(ordered(), entry, next);
    assert.ok(queueOrder);
    entry.value = { ...entry.value, queueOrder };
  };

  reorder(third, other);
  assert.deepEqual(ordered(), [first, third, other]);
  assert.equal(third.value.queuedAt, at(3).toISOString());
  assert.equal(queueOrderAt(ordered(), third, other), null);
  reorder(first, null);
  assert.deepEqual(ordered(), [third, other, first]);
  assert.deepEqual(ordered(me.id), [third, first]);
  assert.deepEqual(other.value, newJob(model, at(2)));

  const fourth = entry("job:4", me, newJob(model, at(4)), true);
  entries.push(fourth);
  assert.deepEqual(ordered(), [third, other, first, fourth]);
  third.value = moved(moved(third.value, "printing", at(5)), "queued", at(6));
  assert.equal(third.value.queueOrder, undefined);
  assert.deepEqual(ordered(), [other, first, fourth, third]);
});

test("jobs added at the same time can repeatedly be placed between close positions", () => {
  const entries = ["a", "b", "c"].map((id) => entry(`job:${id}`, me, newJob(model, at(1)), true));
  assert.deepEqual(columns(entries.toReversed()).queued, entries);
  for (let moves = 0; moves < 100; moves++) {
    const [top, middle, bottom] = columns(entries).queued;
    const order = queueOrderAt([top, middle, bottom], bottom, middle);
    bottom.value = { ...bottom.value, queueOrder: order };
    assert.deepEqual(columns(entries).queued, [top, bottom, middle]);
  }
});

test("someone else's print waiting or happening is a clash; a finished one isn't", () => {
  const entries = [
    entry("job:1", dad, newJob(model, at(1))),
    entry("job:2", mum, moved(newJob(model, at(1)), "printed", at(2))),
    entry("job:3", me, newJob(model, at(1)), true),
    entry("job:4", mum, moved(newJob(model, at(1)), "printing", at(2))),
  ];
  const { others, mine } = clashes(entries);
  assert.deepEqual(
    others.map((e) => e.key),
    ["job:1", "job:4"],
  );
  assert.deepEqual(
    mine.map((e) => e.key),
    ["job:3"],
  );
  assert.equal(listNames(others, "and"), "Dad and Mum");
  assert.equal(listNames([others[0], others[0]], "and"), "Dad");
  assert.equal(listNames([...others, entry("job:5", me, newJob(model, at(1)))], "and"), "Dad, Mum and Ann");
});

test("bulk add queues in grid order, skips active copies and reports failures while continuing", async () => {
  const stored = [
    entry("job:existing", dad, moved(newJob({ id: "busy", name: "Busy" }), "printing", at(1))),
    entry("job:history", me, moved(newJob({ id: "last", name: "Last" }), "printed", at(1)), true),
  ];
  const saved = [];
  const toasts = [];
  const originalId = (id) => (id === "copy" ? "first" : id);
  const thingport = {
    context: { modelIds: ["busy", "first", "copy", "missing", "last", "first"] },
    models: {
      get: async (id) => {
        if (id === "missing") throw new Error("No such model");
        return { id, name: id };
      },
    },
    shared: {
      list: async ({ model }) => stored.filter(({ value }) => originalId(model) === originalId(value.modelId)),
      set: async (key, value, { model }) => {
        assert.equal(model, value.modelId);
        stored.push(entry(key, me, value, true));
        saved.push(model);
      },
    },
    ui: {
      confirm: () => assert.fail("bulk add does not open a confirmation for each duplicate"),
      toast: (...args) => toasts.push(args),
    },
    t: (key, { count, error } = {}) => [key, count, error].filter(Boolean).join(" "),
  };

  await run("queue-selection", thingport);

  assert.deepEqual(saved, ["first", "last"]);
  assert.deepEqual(toasts, [
    [
      "toast.bulkAdded 2 · toast.bulkSkipped 2 · toast.bulkFailed 1 No such model",
      "error",
      { openWindow: "toast.openQueue" },
    ],
  ]);
});

test("bulk removal confirms once and removes only still-matching owned waiting jobs", async () => {
  const byMe = newJob(model, at(1));
  const first = entry("job:a", me, byMe, true);
  const changing = entry("job:b", me, newJob(model, at(2)), true);
  const other = entry("job:a", dad, byMe);
  const printing = entry("job:c", me, moved(byMe, "printing", at(3)), true);
  const printed = entry("job:d", me, moved(byMe, "printed", at(4)), true);
  const unselected = entry("job:e", me, newJob({ id: "other", name: "Other" }, at(3)), true);
  const stored = [first, changing, other, printing, printed, unselected];
  const confirmations = [];
  const toasts = [];
  const written = [];
  const thingport = {
    context: { modelIds: [model.id, "copy"] },
    shared: {
      list: async ({ model: id }) => stored.filter(({ value }) => value.modelId === (id === "copy" ? model.id : id)),
      replace: async ({ key, store, value }, next) => {
        assert.equal(store, "shared");
        assert.equal(next, null);
        const index = stored.findIndex(
          (candidate) => candidate.mine && candidate.key === key && candidate.value === value,
        );
        written.push(key);
        if (index < 0) return false;
        stored.splice(index, 1);
        return true;
      },
    },
    ui: {
      confirm: async (options) => {
        confirmations.push(options);
        changing.value = moved(changing.value, "printing", at(5));
        return true;
      },
      toast: (...args) => toasts.push(args),
    },
    t: (key, { count } = {}) => (count ? `${key} ${count}` : key),
  };

  await run("remove-selection", thingport);

  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].message, "remove.bulkMessage 2");
  assert.equal(confirmations[0].destructive, true);
  assert.deepEqual(written, [first.key, changing.key]);
  assert.deepEqual(stored, [changing, other, printing, printed, unselected]);
  assert.deepEqual(toasts, [
    ["toast.bulkRemoved 1 · toast.bulkChanged 1", "success", { openWindow: "toast.openQueue" }],
  ]);
});

test("models picked on the board: one asks about a duplicate, several skip them, and no toast reopens the board", async () => {
  const stored = [entry("job:busy", dad, newJob({ id: "busy", name: "Busy" }, at(1)))];
  const saved = [];
  const toasts = [];
  const confirmations = [];
  let picks = [];
  const thingport = {
    models: { get: async (id) => ({ id, name: id }) },
    shared: {
      list: async ({ model }) => stored.filter(({ value }) => value.modelId === model),
      set: async (key, value) => {
        stored.push(entry(key, me, value, true));
        saved.push(value.modelId);
      },
    },
    ui: {
      pickModels: async (options) => {
        assert.deepEqual(options, { title: "add.title", confirmLabel: "add.confirm" });
        return picks;
      },
      confirm: async (options) => {
        confirmations.push(options.title);
        return true;
      },
      toast: (...args) => toasts.push(args),
    },
    t: (key, { count, name } = {}) => [key, count, name].filter(Boolean).join(" "),
  };

  assert.equal(await addPicked(thingport), false);
  picks = [{ id: "busy" }];
  assert.equal(await addPicked(thingport), true);
  assert.deepEqual(confirmations, ["dup.queued"]);
  picks = [{ id: "busy" }, { id: "new" }];
  assert.equal(await addPicked(thingport), true);
  assert.deepEqual(saved, ["busy", "new"]);
  assert.deepEqual(toasts, [
    ["toast.queued busy", "success"],
    ["toast.bulkAdded 1 · toast.bulkSkipped 1", "success"],
  ]);
});

test("ids differ without crypto.randomUUID", () => {
  assert.notEqual(newId(), newId());
  assert.equal(
    newId(36, () => 0.5),
    "10i",
  );
});

test("writes to one entry land in the order they were made, after a failed one too", async () => {
  const inTurn = writesInTurn();
  const stored = [];
  const later =
    (ms, value, fail = false) =>
    () =>
      new Promise((resolve, reject) =>
        setTimeout(() => (fail ? reject(new Error("offline")) : resolve(stored.push(value))), ms),
      );
  const first = inTurn("job:1", later(30, "printing"));
  const failed = inTurn("job:1", later(1, "printed", true));
  const last = inTurn("job:1", later(1, "failed"));
  // Another entry doesn't wait for this one's.
  const other = inTurn("job:2", later(1, "other"));
  await other;
  assert.deepEqual(stored, ["other"]);
  await first;
  await assert.rejects(failed, /offline/);
  await last;
  assert.deepEqual(stored, ["other", "printing", "failed"]);
});

test("the board reads every page of jobs, and stops at the first that isn't full", async () => {
  const stored = Array.from({ length: 7 }, (_, i) => ({ key: `job:${i}`, cursor: `c${i}` }));
  const asked = [];
  const shared = {
    list: async (options) => {
      asked.push(options);
      const from = options.before ? stored.findIndex((e) => e.cursor === options.before) + 1 : 0;
      return stored.slice(from, from + 3);
    },
  };
  assert.deepEqual(
    (await allJobs(shared, { model: "m1" }, 3)).map((e) => e.key),
    stored.map((e) => e.key),
  );
  assert.deepEqual(asked, [
    { model: "m1", prefix: "job:" },
    { model: "m1", prefix: "job:", before: "c2" },
    { model: "m1", prefix: "job:", before: "c5" },
  ]);
});

test("a model's page shows one chip a person, the user's first, saying where their prints of it are", () => {
  const job = (status, day) => moved(newJob(model, at(day)), status, at(day + 1));
  const chips = chipsOf([
    entry("job:1", dad, job("printed", 1)),
    entry("job:2", dad, job("printing", 2)),
    entry("job:3", me, job("queued", 3), true),
    entry("about:x", mum, { jobs: 1 }),
  ]);
  assert.deepEqual(
    chips.map((chip) => [chip.user.id, chip.summary.label]),
    [
      ["me", "status.queued"],
      ["dad", "status.printing"],
    ],
  );
});

test("whoever moves a job on prints it, and a job back in the queue is nobody's to print", () => {
  const queued = newJob(model, at(1), "White PLA");
  assert.equal(queued.note, "White PLA");
  const printing = moved(queued, "printing", at(2), dad);
  assert.deepEqual(printing.printer, { id: "dad", name: "Dad" });
  // Finished by whoever finishes it; a move without anyone named keeps who was printing it.
  assert.deepEqual(moved(printing, "printed", at(3), me).printer, { id: "me", name: "Ann" });
  assert.deepEqual(moved(printing, "failed", at(3)).printer, { id: "dad", name: "Dad" });
  assert.equal("printer" in moved(printing, "queued", at(4), dad), false);
  assert.ok(isJob(printing));
  assert.ok(!isJob({ ...printing, printer: { id: "dad" } }));
  assert.ok(!isJob({ ...printing, printer: "dad" }));
  // Someone else's print says who; one's own doesn't, nor does a waiting job.
  assert.deepEqual(printedBy(printing, "mum"), { id: "dad", name: "Dad" });
  assert.equal(printedBy(printing, "dad"), null);
  assert.equal(printedBy(queued, "mum"), null);
  // Only who they are: a picture link written into the job by whoever wrote it isn't loaded.
  const linked = { ...printing, printer: { ...printing.printer, avatarUrl: "http://tracker.example/p.png" } };
  assert.ok(isJob(linked));
  assert.deepEqual(printedBy(linked, "mum"), { id: "dad", name: "Dad" });
});

test("a job lends its model while it waits or prints, and its writer hears when it's done", () => {
  const queued = newJob(model, at(1));
  assert.equal(lends(queued), true);
  assert.equal(lends(moved(queued, "printing", at(2))), true);
  assert.equal(lends(moved(queued, "printed", at(2))), false);
  assert.equal(lends(moved(queued, "failed", at(2))), false);
  assert.deepEqual(notifyFor(queued, "printed"), {
    key: "notify.printed",
    values: { name: "Bracket" },
    tone: "success",
  });
  assert.deepEqual(notifyFor(queued, "failed"), {
    key: "notify.failed",
    values: { name: "Bracket" },
    tone: "error",
  });
  assert.equal(notifyFor(queued, "printing"), undefined);
  // A long name is cut to what a notification takes, so it can't stop the change saving; the job keeps it whole.
  const long = { ...queued, name: `${"x".repeat(198)}😀tail` };
  assert.equal(notifyFor(long, "printed").values.name, `${"x".repeat(198)}…`);
  assert.equal(notifyFor({ ...queued, name: "y".repeat(250) }, "failed").values.name.length, 200);
  assert.equal(long.name.length, 204);
  assert.equal(notifyFor(queued, "queued"), undefined);
});

test("a change to someone else's job is kept over what was read, lending their model as they chose", () => {
  const queued = newJob(model, at(1));
  const printing = moved(queued, "printing", at(2), me);
  // Compared with the value and the lending read, so a writer who stopped lending meanwhile isn't overruled.
  assert.deepEqual(theirChange("job:a", { value: queued, lend: true }, printing), {
    previous: { key: "job:a", store: "shared", value: queued, lend: true },
    next: { key: "job:a", store: "shared", value: printing, lend: true },
  });
  // Done, it stops lending; never lent, a helper doesn't start it; read without the flag, it's not lent.
  assert.equal(
    theirChange("job:a", { value: printing, lend: true }, moved(printing, "printed", at(3))).next.lend,
    false,
  );
  assert.equal(theirChange("job:a", { value: queued, lend: false }, printing).next.lend, false);
  // Back in the queue after it was done, it lends again where they let the reader print theirs; done, it never does.
  const done = moved(printing, "printed", at(3));
  assert.equal(theirChange("job:a", { value: done, lend: false }, moved(done, "queued", at(4)), true).next.lend, true);
  assert.equal(theirChange("job:a", { value: done, lend: false }, moved(done, "queued", at(4))).next.lend, false);
  assert.equal(theirChange("job:a", { value: printing, lend: false }, done, true).next.lend, false);
  assert.deepEqual(theirChange("job:a", { value: queued }, printing).previous.lend, false);
});

test("the user's change to a job is kept only over what the board read, so a printer's change meanwhile stays", async () => {
  const queued = newJob(model, at(1));
  // Someone printing the user's jobs started it after the board read it.
  let current = moved(queued, "printing", at(2), dad);
  let lent = true;
  const sent = [];
  const shared = {
    replace: async (previous, next) => {
      sent.push([previous, next]);
      if (next.model === "gone") throw new Error("No such model");
      if (JSON.stringify(previous.value) !== JSON.stringify(current)) return false;
      if (previous.lend !== undefined && previous.lend !== lent) return false;
      current = next.value;
      lent = Boolean(next.lend);
      return true;
    },
  };
  const noted = { ...queued, note: "Blue please" };
  assert.equal(await saveOver(shared, "job:a", { value: queued, lend: true, model: model.id }, noted, true), null);
  assert.equal(current.printer.id, dad.id);
  // Over what's there now, it's kept, lending its model while it waits or prints, once social features say so.
  const answer = new Promise((resolve) => setTimeout(() => resolve(true), 5));
  const printingNoted = { ...current, note: "Blue please" };
  assert.deepEqual(
    await saveOver(shared, "job:a", { value: current, lend: true, model: model.id }, printingNoted, answer),
    { lend: true, model: model.id },
  );
  assert.deepEqual(sent.at(-1), [
    { key: "job:a", store: "shared", value: moved(queued, "printing", at(2), dad), lend: true },
    { key: "job:a", store: "shared", value: printingNoted, model: model.id, lend: true },
  ]);
  // Lending stopped on another board since it was read: refused, rather than lent again.
  lent = false;
  assert.equal(
    await saveOver(shared, "job:a", { value: current, lend: true, model: model.id }, { ...current, note: "" }, true),
    null,
  );
  assert.equal(current.note, "Blue please");
  // The choice couldn't be read: it lends as it did while it waits or prints, rather than stopping on a failed read.
  lent = true;
  assert.deepEqual(await saveOver(shared, "job:a", { value: current, lend: true, model: model.id }, current, null), {
    lend: true,
    model: model.id,
  });
  lent = false;
  assert.deepEqual(await saveOver(shared, "job:a", { value: current, lend: false, model: model.id }, current, null), {
    lend: false,
    model: model.id,
  });
  // A Thingport instance too old to say whether it lends doesn't compare it.
  assert.deepEqual(await saveOver(shared, "job:a", { value: current }, current, false), {
    lend: false,
    model: model.id,
  });
  assert.equal("lend" in sent.at(-1)[0], false);
  // What it gives back is how it was saved, which the board keeps for the next change of lending.
  const printed = moved(current, "printed", at(3), dad);
  assert.deepEqual(await saveOver(shared, "job:a", { value: current, lend: false, model: model.id }, printed, true), {
    lend: false,
    model: model.id,
  });
  assert.equal(sent.at(-1)[1].lend, false);
  // A model named in the value, as someone printing it can write, isn't the one it's saved with: the stored one is.
  const renamed = { ...moved(current, "queued", at(4)), modelId: "someone-elses" };
  assert.deepEqual(await saveOver(shared, "job:a", { value: current, lend: false, model: model.id }, renamed, true), {
    lend: true,
    model: model.id,
  });
  assert.equal(sent.at(-1)[1].model, model.id);
  // Its model gone, it's saved without one, lending nothing, though it waits again.
  assert.deepEqual(await saveOver(shared, "job:a", { value: current, lend: true, model: "gone" }, current, true), {
    lend: false,
    model: null,
  });
  assert.deepEqual(sent.at(-1)[1], { key: "job:a", store: "shared", value: current });
  // Stored without one already, it isn't given one.
  assert.deepEqual(await saveOver(shared, "job:a", { value: current, lend: false, model: null }, current, true), {
    lend: false,
    model: null,
  });
  assert.equal("model" in sent.at(-1)[1], false);
  // Something under its key that isn't a job, written by someone printing it, is saved over unlent.
  current = null;
  lent = true;
  assert.deepEqual(await saveOver(shared, "job:a", { value: null, lend: true, model: model.id }, null, true), {
    lend: false,
    model: model.id,
  });
  assert.equal(lent, false);
});

test("models are lent only where the user lets people print theirs and social features are on; unread is no choice", async () => {
  const fail = async () => {
    throw new Error("offline");
  };
  const on = async () => ({ enabled: true, chats: false });
  const thingport = (social, audience) => ({ social, shared: { audience } });
  const helping = async () => ({ helpers: true });
  const seeing = async () => ({ helpers: false });
  assert.equal(await lendingOn(thingport(on, helping)), true);
  assert.equal(await lendingOn(thingport(on, seeing)), false);
  assert.equal(await lendingOn(thingport(async () => ({ enabled: false }), helping)), false);
  // The choice just made is the one followed.
  assert.equal(await lendingOn(thingport(on, seeing), { helpers: true }), true);
  // A read that failed decides nothing; seeing only lends nothing, social features read or not.
  assert.equal(await lendingOn(thingport(fail, helping)), null);
  assert.equal(await lendingOn(thingport(on, fail)), null);
  assert.equal(await lendingOn(thingport(fail, seeing)), false);
  assert.equal(await lendingOn(thingport(fail, fail), { helpers: false }), false);
  assert.equal(await socialOn(thingport(fail)), null);
  // The audience's own word on whether models open wins, as social() reads as off when its request fails.
  assert.equal(
    await lendingOn(
      thingport(
        async () => ({ enabled: false }),
        async () => ({ helpers: true, lendsModels: true }),
      ),
    ),
    true,
  );
  assert.equal(await lendingOn(thingport(on, async () => ({ helpers: true, lendsModels: false }))), false);
  assert.equal(await lendingOn(thingport(fail, fail), { helpers: true, lendsModels: true }), true);
  // A Thingport instance too old to say keeps them shut.
  assert.equal(await lendingOn(thingport(undefined, helping)), false);
  assert.equal(await socialOn({}), false);
});

test("the user's jobs lending their models otherwise than they chose are the ones to save again", () => {
  const queued = newJob(model, at(1));
  const mine = (key, job, lend) => ({ ...entry(key, me, job, true), lend });
  const waiting = mine("job:a", queued, false);
  const printing = mine("job:b", moved(queued, "printing", at(2)), false);
  const lending = mine("job:c", queued, true);
  const printed = mine("job:d", moved(queued, "printed", at(3)), false);
  // Saved without its model, gone since: nothing to lend.
  const orphan = { ...mine("job:g", queued, false), modelId: null };
  const all = [
    waiting,
    printing,
    lending,
    printed,
    orphan,
    { ...entry("job:e", dad, queued), lend: false },
    // An older Thingport instance says nothing of lending: nothing is saved again.
    entry("job:f", me, queued, true),
  ];
  // Letting people print them opens those waiting or printing; seeing only shuts those that do.
  assert.deepEqual(relend(all, true), [waiting, printing]);
  assert.deepEqual(relend(all, false), [lending]);
  // Something under a job's key that isn't one, as someone printing it can write, lends nothing: one still lent is
  // shut whatever the choice, and one that isn't is left alone.
  const broken = { ...mine("job:h", queued, true), value: null };
  assert.deepEqual(relend([broken], true), [broken]);
  assert.deepEqual(relend([broken], false), [broken]);
  assert.deepEqual(relend([{ ...broken, lend: false }], true), []);
  assert.equal(lends(null), false);
  assert.equal(lends({ status: "queued" }), false);
});

test("a read of the board that only changes who may print a job is still new", () => {
  const job = entry("job:a", dad, newJob(model, at(1)));
  const here = new Set();
  assert.equal(boardSignature([job], here), boardSignature([{ ...job }], here));
  assert.notEqual(boardSignature([job], here), boardSignature([{ ...job, editable: true }], here));
  // Nor one that only changes how its writer is shown.
  assert.notEqual(boardSignature([job], here), boardSignature([{ ...job, user: { ...dad, name: "Dad K." } }], here));
  assert.notEqual(
    boardSignature([job], here),
    boardSignature([{ ...job, user: { ...dad, avatarUrl: "/a.png" } }], here),
  );
  assert.notEqual(boardSignature([job], here), boardSignature([job], new Set(["dad:job:a"])));
});

test("a chip says who printed someone's request, and says you where it was you", () => {
  const forMum = moved(moved(newJob(model, at(1)), "printing", at(2), dad), "printed", at(3), dad);
  const chips = chipsOf([entry("job:1", mum, forMum)], "dad");
  assert.deepEqual(chips[0].summary, {
    label: "part.printedByYou",
    tone: "done",
    date: "2026-11-03T12:00:00.000Z",
    by: "Dad",
  });
  assert.equal(chipsOf([entry("job:1", mum, forMum)], "me")[0].summary.label, "part.printedBy");
  assert.equal(summaryOf([moved(newJob(model, at(1)), "printing", at(2), mum)], "mum").label, "status.printing");
});

test("one model added asks for a note, which goes with the job; closing the question adds nothing", async () => {
  const stored = [];
  const lent = [];
  const prompts = [];
  let answer = "White PLA";
  const thingport = {
    context: { modelId: "m1" },
    models: { get: async (id) => ({ id, name: "Bracket" }) },
    shared: {
      list: async () => [],
      set: async (key, value, options) => {
        stored.push(value);
        lent.push(options.lend);
      },
      audience: async () => ({ everyone: true, people: [], helpers: true, lendsModels: true }),
    },
    social: async () => ({ enabled: true, chats: false }),
    ui: {
      prompt: async (options) => {
        prompts.push(options);
        return answer;
      },
      toast: () => undefined,
    },
    t: (key) => key,
  };

  await run("queue", thingport);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].model, "m1");
  assert.equal(prompts[0].skipLabel, "add.skip");
  assert.deepEqual(
    stored.map((job) => job.note),
    ["White PLA"],
  );
  // Waiting, with people let print the user's jobs and social features on: it opens its model to whoever sees them.
  assert.deepEqual(lent, [true]);

  answer = null;
  await run("queue", thingport);
  assert.equal(stored.length, 1);

  // Only let see them: nothing is lent.
  answer = "";
  thingport.shared.audience = async () => ({ everyone: true, people: [], helpers: false, lendsModels: true });
  await run("queue", thingport);
  assert.deepEqual(lent, [true, false]);
  assert.equal(stored.at(-1).note, "");

  // Social features off: nothing is lent.
  thingport.shared.audience = async () => ({ everyone: true, people: [], helpers: true, lendsModels: false });
  thingport.social = async () => ({ enabled: false, chats: false });
  await run("queue", thingport);
  assert.deepEqual(lent, [true, false, false]);

  // The choice couldn't be read: a new job lends nothing until it can be.
  thingport.social = async () => ({ enabled: true, chats: false });
  thingport.shared.audience = async () => {
    throw new Error("offline");
  };
  await run("queue", thingport);
  assert.deepEqual(lent, [true, false, false, false]);

  // A Thingport instance without the question or social() still adds, without a note, lending nothing.
  delete thingport.ui.prompt;
  delete thingport.social;
  await run("queue", thingport);
  assert.deepEqual(lent, [true, false, false, false, false]);
});

test("someone queuing the model while the note is written is asked about, keeping the note", async () => {
  const listed = [];
  const stored = [];
  const confirms = [];
  let agree = false;
  const thingport = {
    context: { modelId: "m1" },
    models: { get: async (id) => ({ id, name: "Bracket" }) },
    shared: {
      list: async () => [...listed],
      set: async (key, value) => void stored.push(value),
      audience: async () => ({ everyone: true, people: [], helpers: false }),
    },
    ui: {
      prompt: async () => {
        // Dad queues it meanwhile.
        if (!listed.length) listed.push(entry("job:d", dad, newJob(model, at(1))));
        return "Red PETG";
      },
      confirm: async (options) => {
        confirms.push(options.title);
        return agree;
      },
      toast: () => undefined,
    },
    t: (key) => key,
  };

  await run("queue", thingport);
  assert.deepEqual(confirms, ["dup.queued"]);
  assert.equal(stored.length, 0);

  // Asked about Dad's before the note, it isn't asked about again after it.
  agree = true;
  confirms.length = 0;
  await run("queue", thingport);
  assert.deepEqual(confirms, ["dup.queued"]);
  assert.deepEqual(
    stored.map((job) => job.note),
    ["Red PETG"],
  );

  // A new one after the note, as it was when nothing clashed before: asked, then added with the note written.
  listed.length = 0;
  confirms.length = 0;
  await run("queue", thingport);
  assert.deepEqual(confirms, ["dup.queued"]);
  assert.deepEqual(
    stored.map((job) => job.note),
    ["Red PETG", "Red PETG"],
  );
});

test("someone queuing the model while the choice to lend is read is asked about, or skipped from a grid", async () => {
  const listed = [];
  const stored = [];
  const confirms = [];
  const toasts = [];
  const thingport = {
    context: { modelId: "m1", modelIds: ["m1"] },
    models: { get: async (id) => ({ id, name: "Bracket" }) },
    shared: {
      list: async () => [...listed],
      set: async (key, value) => void stored.push(value),
      audience: async () => {
        // Dad queues it meanwhile.
        if (!listed.length) listed.push(entry("job:d", dad, newJob(model, at(1))));
        return { everyone: true, people: [], helpers: false };
      },
    },
    ui: {
      prompt: async () => "Red PETG",
      confirm: async (options) => {
        confirms.push(options.title);
        return false;
      },
      toast: (message) => void toasts.push(message),
    },
    t: (key) => key,
  };

  await run("queue", thingport);
  assert.deepEqual(confirms, ["dup.queued"]);
  assert.equal(stored.length, 0);

  listed.length = 0;
  await run("queue-selection", thingport);
  assert.equal(stored.length, 0);
  assert.deepEqual(toasts, ["toast.bulkSkipped"]);
});
