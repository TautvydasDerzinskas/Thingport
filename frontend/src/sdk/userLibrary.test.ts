import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreeMfFormat } from "../adapter/format.generated";
import type { Plate, Print, PrintFile, PrintProfile, ProfileFilament } from "../api/prints";

const get = vi.fn<(id: string) => Promise<Print>>();
const listFiles = vi.fn<(id: string) => Promise<PrintFile[]>>();
const addFiles =
  vi.fn<
    (id: string, files: File[], options: object) => Promise<{ print?: Print; print_error?: string; results: object[] }>
  >();
const addPlates = vi.fn<(...args: unknown[]) => Promise<never>>();
const reorderPlates = vi.fn<(id: string, ids: string[]) => Promise<{ print: Print }>>();
const deletePlate = vi.fn<(id: string, plateId: string) => Promise<{ print: Print }>>();
vi.mock("../api/prints", async (importOriginal) => ({
  FilesRefusedError: class FilesRefusedError extends Error {},
  outcomeUnknown: (await importOriginal<typeof import("../api/prints")>()).outcomeUnknown,
  printsApi: {
    get: (id: string) => get(id),
    listFiles: (id: string) => listFiles(id),
    addFiles: (id: string, sent: File[], options: object) => addFiles(id, sent, options),
    addPlates: (...args: unknown[]) => addPlates(...args),
    reorderPlates: (id: string, ids: string[]) => reorderPlates(id, ids),
    deletePlate: (id: string, plateId: string) => deletePlate(id, plateId),
    fileUrl: (url: string) => url,
  },
}));
vi.mock("../api/collections", () => ({ collectionsApi: {} }));
vi.mock("../api/search", () => ({ searchApi: {} }));

const { buildUserLibrary } = await import("./userLibrary");
const { FilesRefusedError } = await import("../api/prints");

const plate = (over: Partial<Plate>): Plate => ({
  id: "p",
  print_id: "m1",
  position: 0,
  filename: "part.3mf",
  mime: "model/3mf",
  size: 1,
  url: "/u",
  ...over,
});
const project: ThreeMfFormat = {
  v: 1,
  kind: "prusa",
  app: "PrusaSlicer",
  appVersion: "2.9.0",
  orcaTag: null,
  printer: "Original Prusa MK4",
  nozzle: 0.4,
  filaments: 1,
  filamentList: [{ type: "PETG", color: "#00FF00", brand: "Prusament" }],
  plates: null,
  dialect: null,
};
const profile = (filaments: ProfileFilament[]): PrintProfile => ({
  title: "Site profile",
  description: null,
  origin: "designer",
  creator: null,
  seconds: null,
  grams: null,
  filaments,
  plates: [],
  printer: "P1S",
  nozzle_mm: null,
  layer_mm: null,
  infill: null,
  walls: null,
  supports: null,
});

async function files(plates: Plate[]) {
  get.mockResolvedValue({
    id: "m1",
    name: "m",
    title: "M",
    tags: [],
    created_at: "2026-11-17T00:00:00Z",
    plates,
    preview_images: [],
    supporting_file_count: 0,
    view_count: 0,
    print_count: 0,
    is_favorite: false,
  });
  return (await buildUserLibrary({ openModel: () => undefined }).models.get("m1")).files;
}

describe("a model's files as a script reads them", () => {
  beforeEach(() => get.mockReset());

  it("says which folder each file is in, as one name can be in two", async () => {
    const [top, a, b] = await files([
      plate({ id: "1" }),
      plate({ id: "2", folder: "A" }),
      plate({ id: "3", folder: "USB C/Handles" }),
    ]);
    expect([top.folder, a.folder, b.folder]).toEqual([null, "A", "USB C/Handles"]);
  });

  it("takes a profile's filaments from the project when the provider gave none", async () => {
    const [file] = await files([plate({ profile_id: "42", profile: profile([]), format: project })]);
    expect(file.profile).toMatchObject({ id: "42", name: "Site profile", printer: "P1S" });
    expect(file.profile?.filaments).toEqual([{ type: "PETG", color: "#00FF00", grams: null, brand: "Prusament" }]);
  });

  it("keeps a profile's own filaments where it has them", async () => {
    const [file] = await files([
      plate({ profile_id: "42", profile: profile([{ type: "PLA", color: "#FF0000", grams: 3 }]), format: project }),
    ]);
    expect(file.profile?.filaments).toEqual([{ type: "PLA", color: "#FF0000", grams: 3, brand: null }]);
  });
});

describe("relatedFiles", () => {
  it("says what each file is and the folder it's in, and null where an older Thingport doesn't", async () => {
    const file = { id: "f1", filename: "frog.scad", mime: "text/plain", size: 10, url: "/print/m1/files/f1" };
    listFiles.mockResolvedValue([
      { ...file, folder: "Source", content_kind: "script" },
      { ...file, id: "f2", filename: "README" },
    ]);

    const related = await buildUserLibrary({ openModel: () => undefined }).models.relatedFiles("m1");

    expect(related.map((one) => [one.id, one.contentKind, one.folder])).toEqual([
      ["f1", "script", "Source"],
      ["f2", null, null],
    ]);
  });
});

describe("addRelatedFiles", () => {
  it("adds the files as supporting files, and keeps the ones saved when another fails", async () => {
    const print: Print = {
      id: "m1",
      name: "Frog",
      tags: [],
      created_at: "2026-12-04T00:00:00Z",
      plates: [],
      preview_images: [],
      supporting_file_count: 1,
      view_count: 0,
      print_count: 0,
      is_favorite: false,
    };
    addFiles.mockResolvedValue({
      print,
      results: [
        { name: "notes.txt", ok: true, id: "f1" },
        { name: "notes.txt", ok: false, status: 413, error: "Too big" },
        { name: "guide.txt", ok: false, status: 503, error: "Still settling", code: "still_settling" },
        { name: "steps.txt", ok: false, status: 409, error: "Still saving", code: "operation_in_progress" },
      ],
    });
    const models = buildUserLibrary({ openModel: () => undefined }).models;

    // Two of a name: the one that failed is told by its place.
    const added = await models.addRelatedFiles("m1", [
      { name: "notes.txt", data: "hi" },
      { name: "notes.txt", data: "x".repeat(10) },
      { name: "guide.txt", data: "steps" },
      { name: "steps.txt", data: "one" },
    ]);
    expect(addFiles).toHaveBeenCalledWith(
      "m1",
      [expect.any(File), expect.any(File), expect.any(File), expect.any(File)],
      {
        as: "supporting",
      },
    );
    expect(added.model.id).toBe("m1");
    // One whose outcome is unknown is told apart from a refusal: it may be on the model already.
    expect(added.failed).toEqual([
      { index: 1, name: "notes.txt", error: "Too big" },
      { index: 2, name: "guide.txt", error: "Still settling", maybeSaved: true },
      { index: 3, name: "steps.txt", error: "Still saving", maybeSaved: true },
    ]);

    // One that can't be made a file is told by its place; the others still go up.
    addFiles.mockResolvedValue({ print, results: [{ name: "readme.md", ok: true, id: "f2" }] });
    const mixed = await models.addRelatedFiles("m1", [
      { name: "", data: "x" },
      { name: "readme.md", data: "# hi" },
    ]);
    expect(addFiles).toHaveBeenLastCalledWith("m1", [expect.any(File)], { as: "supporting" });
    expect(mixed.failed).toEqual([{ index: 0, name: "", error: "A file needs a name" }]);

    // The files in, but the model not read with them: read again on its own, the results kept.
    addFiles.mockResolvedValue({
      print_error: "The files are saved, but the model couldn't be read after them; read it again",
      results: [{ name: "notes.txt", ok: true, id: "f3" }],
    });
    get.mockResolvedValue(print);
    const unread = await models.addRelatedFiles("m1", [{ name: "notes.txt", data: "hi" }]);
    expect(get).toHaveBeenCalledWith("m1");
    expect([unread.model.id, unread.failed]).toEqual(["m1", []]);
    // Unread again: the error says which went in, so they aren't sent again blind.
    get.mockRejectedValueOnce(new Error("Failed to load the model"));
    await expect(models.addRelatedFiles("m1", [{ name: "notes.txt", data: "hi" }])).rejects.toThrow(
      "Added notes.txt, but the model couldn't be read after: Failed to load the model",
    );
    // Two of a name, one in and one not: each told by its place, as the answer would have.
    addFiles.mockResolvedValue({
      print_error: "The files are saved, but the model couldn't be read after them; read it again",
      results: [
        { name: "notes.txt", ok: false, status: 503, error: "Still settling", code: "still_settling" },
        { name: "notes.txt", ok: true, id: "f4" },
      ],
    });
    get.mockRejectedValueOnce(new Error("Failed to load the model"));
    await expect(
      models.addRelatedFiles("m1", [
        { name: "notes.txt", data: "a" },
        { name: "notes.txt", data: "b" },
      ]),
    ).rejects.toMatchObject({
      added: [{ index: 1, name: "notes.txt" }],
      failed: [{ index: 0, name: "notes.txt", error: "Still settling", maybeSaved: true }],
    });
  });

  it("throws the first input's error when none is added, one that never went up included", async () => {
    addFiles.mockRejectedValue(new FilesRefusedError("Only a model file can be a plate"));
    const models = buildUserLibrary({ openModel: () => undefined }).models;
    await expect(
      models.addRelatedFiles("m1", [
        { name: "", data: "x" },
        { name: "guide.pdf", data: "%PDF" },
      ]),
    ).rejects.toThrow("A file needs a name");
    await expect(models.addRelatedFiles("m1", [{ name: "guide.pdf", data: "%PDF" }])).rejects.toThrow(
      "Only a model file can be a plate",
    );
    // An answer that couldn't be read says nothing of what was saved: told as it is.
    addFiles.mockRejectedValue(new SyntaxError("Unexpected end of JSON input"));
    await expect(
      models.addRelatedFiles("m1", [
        { name: "", data: "x" },
        { name: "guide.pdf", data: "%PDF" },
      ]),
    ).rejects.toThrow("Unexpected end of JSON input");
  });
});

describe("replaceFile", () => {
  const before = {
    id: "m1",
    name: "Frog",
    tags: [],
    created_at: "2026-12-04T00:00:00Z",
    plates: [plate({ id: "p1" }), plate({ id: "p2", position: 1 })],
    preview_images: [],
    supporting_file_count: 0,
    view_count: 0,
    print_count: 0,
    is_favorite: false,
  } satisfies Print;
  beforeEach(() => {
    for (const mock of [get, addFiles, addPlates, reorderPlates, deletePlate]) mock.mockReset();
    get.mockResolvedValue(before);
  });

  it("asks for the new file as a plate, so one that can't be is refused before anything is saved", async () => {
    addFiles.mockRejectedValue(new FilesRefusedError("Only a 3D, laser or sliced file can be a plate"));
    const { models } = buildUserLibrary({ openModel: () => undefined });
    await expect(models.replaceFile("m1", "p1", { name: "guide.pdf", data: "%PDF" })).rejects.toThrow("can be a plate");
    expect(addFiles).toHaveBeenCalledWith("m1", [expect.any(File)], { as: "plate" });
    expect(addPlates).not.toHaveBeenCalled();
    expect(reorderPlates).not.toHaveBeenCalled();
  });

  it("puts the new plate where the old one was, then removes the old one", async () => {
    addFiles.mockResolvedValue({
      print: before,
      results: [{ name: "new.stl", ok: true, id: "p3", filename: "new.stl", kind: "plate" }],
    });
    reorderPlates.mockResolvedValue({ print: before });
    deletePlate.mockResolvedValue({ print: before });
    const { models } = buildUserLibrary({ openModel: () => undefined });
    await models.replaceFile("m1", "p1", { name: "new.stl", data: "solid" });
    expect(reorderPlates).toHaveBeenCalledWith("m1", ["p3", "p2", "p1"]);
    expect(deletePlate).toHaveBeenCalledWith("m1", "p1");
  });
});
