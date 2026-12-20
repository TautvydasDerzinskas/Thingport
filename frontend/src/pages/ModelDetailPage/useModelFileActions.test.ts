import i18next from "i18next";
import { describe, expect, it, vi } from "vitest";
import {
  FilesRefusedError,
  PlateSetChangedError,
  PrintApiError,
  printsApi,
  type AddedFileResult,
  type Plate,
  type Print,
} from "../../api/prints";
import en from "../../i18n/locales/en.json";
import {
  addKeyFor,
  addUnderKey,
  addedToastText,
  canBePlate,
  canBeSupporting,
  eachOutcomeKnown,
  maybeSaved,
  modelAfter,
  orderOnto,
  restoredToastText,
  sendPlateOrder,
  setViewClosed,
} from "./useModelFileActions";

const i18n = i18next.createInstance();
await i18n.init({
  lng: "en",
  defaultNS: "models",
  resources: { en: { models: en.models, app: en.app } },
  // As the app's (src/i18n/index.ts): React escapes what it shows.
  interpolation: { escapeValue: false },
});
const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

const ok = (filename: string, kind: "plate" | "supporting" | "prepared"): AddedFileResult => ({
  name: filename,
  ok: true,
  id: `id-${filename}`,
  filename,
  kind,
});
const refused = (name: string, error: string): AddedFileResult => ({ name, ok: false, status: 400, error });

describe("the toast after files are added", () => {
  it("says where one file went, with Undo only for one that became a plate", () => {
    expect(addedToastText([ok("guide.pdf", "supporting")], t, 2)).toEqual({
      message: "Added guide.pdf to supporting files",
      severity: "success",
      undoPlate: null,
    });
    expect(addedToastText([ok("lid.stl", "plate")], t, 2)).toEqual({
      message: "lid.stl went to model files: it makes a plate",
      severity: "success",
      undoPlate: { id: "id-lid.stl", name: "lid.stl" },
    });
    expect(addedToastText([ok("job.gcode", "prepared")], t, 2).message).toBe("job.gcode is now the prepared print");
  });

  it("offers no Undo for the model's only plate, which stays a plate", () => {
    expect(addedToastText([ok("lid.stl", "plate")], t, 1).undoPlate).toBeNull();
  });

  it("counts several, and how many became plates", () => {
    expect(addedToastText([ok("a.pdf", "supporting"), ok("b.txt", "supporting")], t, 2).message).toBe("Files added: 2");
    const mixed = addedToastText([ok("a.stl", "plate"), ok("b.txt", "supporting"), ok("c.3mf", "plate")], t, 2);
    expect(mixed).toEqual({
      message: "Files added: 3, 2 of them to model files",
      severity: "success",
      undoPlate: null,
    });
  });

  it("names what wasn't added, as a warning beside what was and an error alone", () => {
    expect(addedToastText([ok("a.pdf", "supporting"), refused("b.exe", "Too large")], t, 2)).toEqual({
      message: "Added a.pdf to supporting files. b.exe wasn't added: Too large",
      severity: "warning",
      undoPlate: null,
    });
    expect(addedToastText([refused("a.zip", "No"), refused("b.zip", "No")], t, 2)).toEqual({
      message: "Not added (2): a.zip, b.zip",
      severity: "error",
      undoPlate: null,
    });
  });
});

describe("the toast after missing files are restored", () => {
  it("counts what came back", () => {
    expect(restoredToastText({ restored: ["a", "b"], left: [] }, t)).toEqual({
      message: "Files restored: 2",
      severity: "success",
    });
  });

  it("names what didn't come back, grouped by why, and warns", () => {
    const answer = {
      restored: ["a"],
      left: [
        { name: "guide.pdf", reason: "fetch" as const },
        { name: "big.zip", reason: "limit" as const },
        { name: "notes.txt", reason: "fetch" as const },
      ],
    };
    expect(restoredToastText(answer, t)).toEqual({
      message:
        "Files restored: 1. Not restored (The site didn't send it): guide.pdf, notes.txt. Not restored (Over the limit per model): big.zip",
      severity: "warning",
    });
  });

  it("says they wait for Grab's next visit to the site, warning of those left out anyway", () => {
    expect(restoredToastText({ restored: [], left: [], waiting: true }, t, "MakerOnline")).toEqual({
      message: "Waits for Thingport Grab: open MakerOnline in a browser with Grab and the files come back",
      severity: "info",
    });
    const over = { restored: [], left: [{ name: "big.zip", reason: "limit" as const }], waiting: true };
    expect(restoredToastText(over, t, "MakerOnline").severity).toBe("warning");
  });

  it("is an error when none came back, and says so when there was nothing left to fetch", () => {
    expect(restoredToastText({ restored: [], left: [{ name: "a.pdf", reason: "off" }] }, t).severity).toBe("error");
    expect(restoredToastText({ restored: [], left: [] }, t)).toEqual({
      message: "Nothing left to restore",
      severity: "success",
    });
  });
});

describe("a refused change", () => {
  it("may be saved when its names are but a file didn't move, or its outcome is still settling", () => {
    expect(maybeSaved(new PrintApiError("moved later", 500, "rename_unfinished"))).toBe(true);
    expect(maybeSaved(new PrintApiError("settling", 503, "still_settling"))).toBe(true);
    expect(maybeSaved(new PrintApiError("Keep the extension", 400, null))).toBe(false);
    expect(maybeSaved(new Error("offline"))).toBe(false);
  });
});

describe("the model after a saved change", () => {
  it("is the one the answer carries, or read again when the answer couldn't carry it", async () => {
    const answered = { id: "p1", title: "Answered" } as Print;
    const reread = { id: "p1", title: "Read again" } as Print;
    const get = vi.spyOn(printsApi, "get").mockResolvedValue(reread);
    try {
      expect(await modelAfter("p1", { print: answered })).toBe(answered);
      expect(get).not.toHaveBeenCalled();
      expect(await modelAfter("p1", {})).toBe(reread);
      expect(get).toHaveBeenCalledWith("p1");
    } finally {
      get.mockRestore();
    }
  });
});

describe("a plate order sent while another editor changes the plates", () => {
  const plates = (...ids: string[]) => ids.map((id, position) => ({ id, position }));
  const plate = (id: string, position: number): Plate => ({
    id,
    print_id: "p1",
    position,
    filename: `${id}.stl`,
    mime: "model/stl",
    size: 1,
    url: `/print/p1/plate/${id}/file/${id}.stl`,
  });
  const model = (...ids: string[]) => ({ id: "p1", plates: ids.map(plate) }) as Print;

  it("goes onto the plates there are now, those it didn't name after it in their own order", () => {
    expect(orderOnto(["b", "a"], plates("a", "b", "c"))).toEqual(["b", "a", "c"]);
    expect(orderOnto(["b", "a", "c"], plates("c", "a"))).toEqual(["a", "c"]);
    expect(
      orderOnto(
        ["b", "a"],
        [
          { id: "c", position: 0 },
          { id: "b", position: 2 },
          { id: "a", position: 1 },
        ],
      ),
    ).toEqual(["b", "a", "c"]);
  });

  it("reads the model again and sends the order onto its plates, never the stale list again", async () => {
    const now = model("a", "b", "c");
    const saved = { id: "p1", title: "Saved" } as Print;
    const reorder = vi
      .spyOn(printsApi, "reorderPlates")
      .mockRejectedValueOnce(new PlateSetChangedError("changed"))
      .mockResolvedValueOnce({ print: saved });
    const get = vi.spyOn(printsApi, "get").mockResolvedValue(now);
    const onRead = vi.fn<(print: Print) => void>();
    try {
      expect(await sendPlateOrder("p1", ["b", "a"], onRead)).toBe(saved);
      expect(reorder.mock.calls.map(([, ids]) => ids)).toEqual([
        ["b", "a"],
        ["b", "a", "c"],
      ]);
      expect(onRead).toHaveBeenCalledWith(now);
    } finally {
      reorder.mockRestore();
      get.mockRestore();
    }
  });

  it("puts the order asked for onto each read, so a plate it didn't name keeps its place among the others", async () => {
    const reorder = vi
      .spyOn(printsApi, "reorderPlates")
      .mockRejectedValueOnce(new PlateSetChangedError("changed"))
      .mockRejectedValueOnce(new PlateSetChangedError("changed again"))
      .mockResolvedValueOnce({ print: model("b", "a", "d", "c") });
    const get = vi
      .spyOn(printsApi, "get")
      .mockResolvedValueOnce(model("a", "b", "c"))
      .mockResolvedValueOnce(model("a", "b", "d", "c"));
    try {
      await sendPlateOrder("p1", ["b", "a"], () => undefined);
      expect(reorder.mock.calls.map(([, ids]) => ids)).toEqual([
        ["b", "a"],
        ["b", "a", "c"],
        ["b", "a", "d", "c"],
      ]);
    } finally {
      reorder.mockRestore();
      get.mockRestore();
    }
  });

  it("gives up after a few tries, the page left with the plates read last", async () => {
    const now = model("a", "b", "c");
    const reorder = vi.spyOn(printsApi, "reorderPlates").mockRejectedValue(new PlateSetChangedError("changed"));
    const get = vi.spyOn(printsApi, "get").mockResolvedValue(now);
    const onRead = vi.fn<(print: Print) => void>();
    try {
      await expect(sendPlateOrder("p1", ["b", "a"], onRead)).rejects.toBeInstanceOf(PlateSetChangedError);
      expect(reorder).toHaveBeenCalledTimes(3);
      expect(onRead).toHaveBeenLastCalledWith(now);
    } finally {
      reorder.mockRestore();
      get.mockRestore();
    }
  });
});

describe("which supporting files can move to the model files", () => {
  it("takes a mesh, laser or sliced file, and of CAD files only an F3D, as the server does", () => {
    expect(canBePlate({ kind: "mesh", name: "part.stl" })).toBe(true);
    expect(canBePlate({ kind: "laser", name: "sign.lbrn2" })).toBe(true);
    expect(canBePlate({ kind: "sliced", name: "job.gcode" })).toBe(true);
    expect(canBePlate({ kind: "cad", name: "Bracket.F3D" })).toBe(true);
    expect(canBePlate({ kind: "cad", name: "Clamp.iges" })).toBe(false);
    expect(canBePlate({ kind: "document", name: "guide.pdf" })).toBe(false);
    expect(canBePlate({ kind: null, name: "notes.txt" })).toBe(false);
  });

  it("never takes a .gltf, which needs the files it names", () => {
    expect(canBePlate({ kind: "mesh", name: "Scene.GLTF" })).toBe(false);
    expect(canBePlate({ kind: "mesh", name: "scene.glb" })).toBe(true);
  });

  it("never takes junk, an F3D name or not", () => {
    expect(canBePlate({ kind: "junk", name: "._Bracket.f3d" })).toBe(false);
  });
});

describe("which model files can move to the supporting files", () => {
  it("takes one while another plate stays, never a print profile's", () => {
    expect(canBeSupporting({ profile_id: null }, 2)).toBe(true);
    expect(canBeSupporting({}, 1)).toBe(false);
    expect(canBeSupporting({ profile_id: "profile" }, 3)).toBe(false);
  });
});

describe("the key an addition goes under", () => {
  const file = (name: string, size = 3) => new File(["x".repeat(size)], name, { lastModified: 1 });
  let made = 0;
  const newId = () => `op${++made}`;

  it("is the unsettled try's for the same files in the same order, so they're never saved twice", async () => {
    const first = await addKeyFor([file("a.pdf"), file("b.stl")], undefined, [], newId);
    const other = await addKeyFor([file("c.txt")], undefined, [], newId);
    expect(await addKeyFor([file("a.pdf"), file("b.stl")], undefined, [other, first], newId)).toBe(first);
  });

  it("is a new one for other files, another order, another role or once the last try settled", async () => {
    const first = await addKeyFor([file("a.pdf"), file("b.stl")], undefined, [], newId);
    const others = await Promise.all([
      addKeyFor([file("b.stl"), file("a.pdf")], undefined, [first], newId),
      addKeyFor([file("a.pdf"), file("b.stl", 4)], undefined, [first], newId),
      addKeyFor([file("a.pdf"), file("b.stl")], "supporting", [first], newId),
      addKeyFor([file("a.pdf"), file("b.stl")], undefined, [], newId),
    ]);
    expect(new Set([first.opId, ...others.map((key) => key.opId)]).size).toBe(5);
  });

  it("is a new one for files that only look the same, or that the try's can't be compared with any more", async () => {
    const first = await addKeyFor([file("a.pdf")], undefined, [], newId);
    const lookalike = new File(["y".repeat(3)], "a.pdf", { lastModified: 1 });
    expect((await addKeyFor([lookalike], undefined, [first], newId)).opId).not.toBe(first.opId);
    // Moved or changed on disk since: the browser can't read it.
    const gone = new File(["x".repeat(3)], "a.pdf", { lastModified: 1 });
    gone.slice = () => ({ arrayBuffer: () => Promise.reject(new Error("NotReadableError")) }) as unknown as Blob;
    const unreadable = { ...first, files: [gone] };
    expect((await addKeyFor([file("a.pdf")], undefined, [unreadable], newId)).opId).not.toBe(first.opId);
  });
});

describe("an addition sent under its key", () => {
  const file = (name: string) => new File(["x"], name, { lastModified: 1 });
  let made = 0;
  const newId = () => `key${++made}`;

  it("keeps every unsettled try's key, whatever went since, until its own answer settles it", async () => {
    const sent: string[] = [];
    const lost = new Error("Network down");
    const losing = async (opId: string) => {
      sent.push(opId);
      throw lost;
    };
    await expect(addUnderKey("m-keys", [file("a.pdf")], undefined, losing, { newId })).rejects.toBe(lost);
    const other = await addUnderKey("m-keys", [file("b.pdf")], undefined, async (opId) => opId, { newId });
    other.settle();
    // A's files again, after another addition settled: under A's key still.
    const again = await addUnderKey("m-keys", [file("a.pdf")], undefined, async (opId) => opId, { newId });
    expect(again.answer).toBe(sent[0]);
    again.settle();
    const fresh = await addUnderKey("m-keys", [file("a.pdf")], undefined, async (opId) => opId, { newId });
    expect(fresh.answer).not.toBe(sent[0]);
    fresh.settle();
  });

  it.each([
    ["used for other files", "operation_key_reused"],
    ["whose saved files are gone since", "operation_result_gone"],
  ])("sends files refused under a key %s again at once, under one of their own", async (_, code) => {
    const lost = new Error("Network down");
    await expect(
      addUnderKey(
        `m-${code}`,
        [file("a.stl")],
        undefined,
        async () => {
          throw lost;
        },
        { newId },
      ),
    ).rejects.toBe(lost);
    const sent: string[] = [];
    const { answer, settle } = await addUnderKey(
      `m-${code}`,
      [file("a.stl")],
      undefined,
      async (opId) => {
        sent.push(opId);
        if (sent.length === 1) throw new FilesRefusedError("That key can't serve these files", code);
        return "saved";
      },
      { newId },
    );
    expect(answer).toBe("saved");
    expect(new Set(sent).size).toBe(2);
    settle();
  });

  it("keeps the key through any other refusal, which may follow what an earlier try saved", async () => {
    const sent: string[] = [];
    const refusing = async (opId: string) => {
      sent.push(opId);
      throw new FilesRefusedError("Too large", null);
    };
    await expect(addUnderKey("m-refused", [file("big.stl")], undefined, refusing, { newId })).rejects.toThrow(
      "Too large",
    );
    await expect(addUnderKey("m-refused", [file("big.stl")], undefined, refusing, { newId })).rejects.toThrow(
      "Too large",
    );
    expect(sent[1]).toBe(sent[0]);
  });
});

describe("the same addition sent twice at once", () => {
  const file = (name: string) => new File(["x"], name, { lastModified: 1 });
  let made = 0;
  const newId = () => `twice${++made}`;

  it("goes once, the second waiting for the first's answer, stale key and all", async () => {
    const lost = new Error("Network down");
    await expect(
      addUnderKey(
        "m-twice",
        [file("a.pdf")],
        undefined,
        async () => {
          throw lost;
        },
        { newId },
      ),
    ).rejects.toBe(lost);
    // The first try's file was removed since: its key is refused, and the files go again under a new one.
    const sent: string[] = [];
    let release = () => undefined as void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    const send = async (opId: string) => {
      sent.push(opId);
      if (sent.length === 1) throw new FilesRefusedError("Gone since", "operation_result_gone");
      await held;
      return `saved under ${opId}`;
    };
    const first = addUnderKey("m-twice", [file("a.pdf")], undefined, send, { newId });
    const second = addUnderKey("m-twice", [file("a.pdf")], undefined, send, { newId });
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(sent).toHaveLength(2);
    expect(b.answer).toBe(a.answer);
    a.settle();
    b.settle();
  });

  it("keeps its key until each view that shared it has settled", async () => {
    const sent: string[] = [];
    const send = async (opId: string) => {
      sent.push(opId);
      return opId;
    };
    const both = (model: string) =>
      Promise.all([{}, {}].map((view) => addUnderKey(model, [file("v.pdf")], undefined, send, { view, newId })));

    // One view showed the model, twice over; the other couldn't read it: the same files again go under that key.
    const [a] = await both("m-views");
    a.settle();
    a.settle();
    const retry = await addUnderKey("m-views", [file("v.pdf")], undefined, send, { view: {}, newId });
    expect(retry.answer).toBe(sent[0]);

    // Both showed it: the same files again are a new addition.
    const [c, d] = await both("m-views-both");
    c.settle();
    d.settle();
    const again = await addUnderKey("m-views-both", [file("v.pdf")], undefined, send, { newId });
    expect(again.answer).not.toBe(c.answer);
  });

  it("lets a closed view's hold go once another view has shown the model, keeping its key until then", async () => {
    const sent: string[] = [];
    const send = async (opId: string) => {
      sent.push(opId);
      return opId;
    };
    const closing = {};
    // It had its answer but couldn't read the model, then closed: the same files from a new view still go under its key.
    await addUnderKey("m-closed", [file("c.pdf")], undefined, send, { view: closing, newId });
    setViewClosed(closing, true);
    const reopened = await addUnderKey("m-closed", [file("c.pdf")], undefined, send, { view: {}, newId });
    expect(reopened.answer).toBe(sent[0]);
    // That view showed the model: the closed one's hold goes with its own, so the same files again are a new addition.
    reopened.settle();
    const again = await addUnderKey("m-closed", [file("c.pdf")], undefined, send, { newId });
    expect(again.answer).not.toBe(sent[0]);

    // A view still open keeps its hold, whatever another settles.
    const open = {};
    const first = await addUnderKey("m-open", [file("o.pdf")], undefined, send, { view: open, newId });
    const other = await addUnderKey("m-open", [file("o.pdf")], undefined, send, { view: {}, newId });
    other.settle();
    expect((await addUnderKey("m-open", [file("o.pdf")], undefined, send, { newId })).answer).toBe(first.answer);
  });

  it("keeps a closed view's hold through a settle of an older answer, as its own later one may not be known", async () => {
    const sent: string[] = [];
    const send = async (opId: string) => {
      sent.push(opId);
      return opId;
    };
    // One view has its answer and is still reading the model when another sends the same files under the key again,
    // has an answer it can't settle, and closes.
    const reading = await addUnderKey("m-closed-later", [file("l.pdf")], undefined, send, { view: {}, newId });
    const closing = {};
    await addUnderKey("m-closed-later", [file("l.pdf")], undefined, send, { view: closing, newId });
    setViewClosed(closing, true);
    reading.settle();
    const again = await addUnderKey("m-closed-later", [file("l.pdf")], undefined, send, { view: {}, newId });
    expect(again.answer).toBe(sent[0]);
    // The latest answer's view settling lets it go.
    again.settle();
    expect((await addUnderKey("m-closed-later", [file("l.pdf")], undefined, send, { newId })).answer).not.toBe(sent[0]);
  });

  it("sends other files that only look the same after it, under a key of their own that leaves its key be", async () => {
    const steps: string[] = [];
    let release = () => undefined as void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    let firstKey = "";
    const sendX = async (opId: string) => {
      firstKey = opId;
      steps.push("x sent");
      await held;
      steps.push("x saved");
      return "x";
    };
    // The server would find other bytes under the key x went under, and refuse it.
    const sendY = async (opId: string) => {
      steps.push(opId === firstKey ? "y sent under x's key" : "y sent");
      if (opId === firstKey) throw new FilesRefusedError("That key saved other files", "operation_key_reused");
      return "y";
    };
    const x = new File(["x"], "same.stl", { lastModified: 5 });
    const y = new File(["y"], "same.stl", { lastModified: 5 });
    const xView = {};
    const first = addUnderKey("m-lookalike", [x], undefined, sendX, { view: xView, newId });
    const second = addUnderKey("m-lookalike", [y], undefined, sendY, { view: {}, newId });
    release();
    const [a, b] = await Promise.all([first, second]);
    expect([a.answer, b.answer]).toEqual(["x", "y"]);
    expect(steps).toEqual(["x sent", "x saved", "y sent"]);
    // Y's view showed the model, x's couldn't read it: x's files again still go under x's key.
    b.settle();
    const retry = await addUnderKey(
      "m-lookalike",
      [new File(["x"], "same.stl", { lastModified: 5 })],
      undefined,
      async (opId) => opId,
      { view: xView, newId },
    );
    expect(retry.answer).toBe(firstKey);
  });

  it("keeps its key for a view still reading the model, whatever later sends of the same files settle", async () => {
    const send = async (opId: string) => opId;
    const [a, b] = [{}, {}];
    const first = await addUnderKey("m-later", [file("l.pdf")], undefined, send, { view: a, newId });
    // A's view is still reading the model when B's sends the same files: B's gets what A's saved.
    const later = await addUnderKey("m-later", [file("l.pdf")], undefined, send, { view: b, newId });
    expect(later.answer).toBe(first.answer);
    later.settle();
    // A's read failed: sent again from A's view, the files still go under that key.
    const retry = await addUnderKey("m-later", [file("l.pdf")], undefined, send, { view: a, newId });
    expect(retry.answer).toBe(first.answer);
    retry.settle();
    // Every view has shown the model: the same files again are a new addition.
    const fresh = await addUnderKey("m-later", [file("l.pdf")], undefined, send, { view: b, newId });
    expect(fresh.answer).not.toBe(first.answer);
  });
});

describe("whether an addition's answer settles its key", () => {
  it("does when each file was saved or refused, not while one may still have been saved", () => {
    const failing = (status: number, code?: string): AddedFileResult => ({
      name: "b.pdf",
      ok: false,
      status,
      error: "x",
      code,
    });
    expect(eachOutcomeKnown([ok("a.pdf", "supporting"), refused("b.pdf", "Too large")])).toBe(true);
    expect(eachOutcomeKnown([ok("a.pdf", "supporting"), failing(503)])).toBe(false);
    expect(eachOutcomeKnown([failing(409, "operation_in_progress")])).toBe(false);
  });
});
