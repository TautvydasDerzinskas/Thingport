import type { TFunction } from "i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { categoriesApi as CategoriesApi } from "../../api/categories";
import type { Print, printsApi as PrintsApi, StagedArchive, UploadDryRun, UploadPlan } from "../../api/prints";
import type { ImportAsChoice, ImportAsConfig } from "./ImportAsDialog";

const api = vi.hoisted(() => ({
  planUpload: vi.fn<typeof PrintsApi.planUpload>(),
  upload: vi.fn<typeof PrintsApi.upload>(),
  stageArchive: vi.fn<typeof PrintsApi.stageArchive>(),
  importArchive: vi.fn<typeof PrintsApi.importArchive>(),
  archiveImport: vi.fn<typeof PrintsApi.archiveImport>(),
  dropArchive: vi.fn<typeof PrintsApi.dropArchive>(),
}));
vi.mock("../../api/prints", () => ({
  printsApi: api,
  NothingStandsAloneError: class NothingStandsAloneError extends Error {},
}));
vi.mock("../../api/categories", () => ({
  categoriesApi: {
    list: vi.fn<typeof CategoriesApi.list>(async () => []),
    create: vi.fn<typeof CategoriesApi.create>(async (name, _tags, parentId) => ({
      id: parentId ? `${parentId}/${name}` : name,
    })),
  },
}));

const { UnauthorizedError } = await import("../../api/client");
const { categoriesApi } = await import("../../api/categories");
const { NothingStandsAloneError } = await import("../../api/prints");
const { createUploadFlow, pickName } = await import("./uploadFlow");
const { newUploadTally } = await import("./uploadToasts");

const { planUpload, upload, stageArchive, importArchive, archiveImport, dropArchive } = api;

const t = ((key: string, options?: { count?: number }) => `${key}:${options?.count ?? ""}`) as TFunction;

const printOf = (id: string) => ({ id, name: id, title: id }) as Print;

const entry = (relativePath: string, size = 1) => ({
  file: new File(["x".repeat(size)], relativePath.split("/").pop()!),
  relativePath,
});

const counts = (models: number, skipped = 0) => ({ models, plates: models, supporting: 0, pictures: 0, skipped });

/** A dry run whose every mode is `plan`, unless given its own. */
function dryRunOf(
  plan: UploadPlan,
  {
    asks = false,
    default_mode = "one",
    archives = [],
    plans = {},
  }: Partial<Pick<UploadDryRun, "asks" | "default_mode" | "archives">> & {
    plans?: Partial<UploadDryRun["plans"]>;
  } = {},
): UploadDryRun {
  return { asks, default_mode, stand_alone: [], archives, plans: { one: plan, folder: plan, files: plan, ...plans } };
}

function setup(answer: (config: ImportAsConfig) => ImportAsChoice | null = () => null) {
  const ask = vi.fn<(config: ImportAsConfig) => Promise<ImportAsChoice | null>>(async (config) => answer(config));
  const onUnauthorized = vi.fn<() => void>();
  const flow = createUploadFlow({ categoryId: "lib", t, ask, onUnauthorized, wait: async () => undefined });
  return { flow, ask, onUnauthorized, tally: newUploadTally() };
}

/** Each upload request: its files, then its options. */
const sent = () =>
  upload.mock.calls.map(([files, options]) => ({ files: (files as File[]).map((file) => file.name), ...options }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  upload.mockImplementation(async (files) => ({ prints: [printOf((files as File[])[0].name)] }));
});

describe("a pick that can't split", () => {
  it("goes up at once as one model, the server's plan sent with its sizes, nothing asked", async () => {
    planUpload.mockResolvedValue(
      dryRunOf({
        models: [{ name: null, category: [], root: "", files: ["Frog.stl", "Assembly.pdf"] }],
        skipped: [],
        counts: counts(1),
      }),
    );
    const { flow, ask, tally } = setup();
    await flow.uploadPlanned([entry("Frog.stl", 3), entry("Assembly.pdf", 5)], tally);

    expect(planUpload).toHaveBeenCalledWith(["Frog.stl", "Assembly.pdf"], [3, 5]);
    expect(ask).not.toHaveBeenCalled();
    expect(sent()).toEqual([
      {
        files: ["Frog.stl", "Assembly.pdf"],
        category_id: "lib",
        mode: "multiplate",
        notify: true,
        name: undefined,
        folders: [null, null],
      },
    ]);
    expect(tally).toMatchObject({ uploaded: 1, batched: false, refused: [] });
  });

  it("names what no model takes, and uploads nothing when nothing stands alone", async () => {
    planUpload.mockResolvedValue(dryRunOf({ models: [], skipped: ["Manual.pdf"], counts: counts(0, 1) }));
    const { flow, tally } = setup();
    await flow.uploadPlanned([entry("Manual.pdf")], tally);
    expect(upload).not.toHaveBeenCalled();
    expect(tally.refused).toEqual(["Manual.pdf"]);
  });
});

describe("a folder that can't split", () => {
  it("goes up in name order as one model, named after its folder and filed in the folders above it", async () => {
    planUpload.mockImplementation(async (paths) =>
      dryRunOf({
        models: [{ name: null, category: [], root: "Shelf/Again", files: paths }],
        skipped: [],
        counts: counts(1),
      }),
    );
    const { flow, tally } = setup();
    await flow.uploadPlanned(
      [entry("Shelf/Again/z.stl"), entry("Shelf/Again/docs/b.pdf"), entry("Shelf/Again/a.png")],
      tally,
    );
    expect(planUpload.mock.calls[0][0]).toEqual(["Shelf/Again/a.png", "Shelf/Again/docs/b.pdf", "Shelf/Again/z.stl"]);
    expect(sent()).toEqual([
      {
        files: ["a.png", "b.pdf", "z.stl"],
        category_id: "lib/Shelf",
        mode: "multiplate",
        notify: true,
        name: "Again",
        folders: [null, "docs", null],
      },
    ]);
  });
});

describe("files that could split", () => {
  const folderPlan: UploadPlan = {
    models: [
      {
        name: "Dragon",
        category: ["Kit"],
        root: "Kit/Dragon",
        files: ["Kit/Dragon/body.stl", "Kit/Dragon/docs/a.pdf"],
      },
      { name: "Stand", category: ["Kit"], root: "Kit/Stand", files: ["Kit/Stand/stand.3mf"] },
    ],
    skipped: ["Kit/readme.txt"],
    counts: counts(2, 1),
  };
  // In name order, as a folder's files are sent.
  const paths = ["Kit/Dragon/body.stl", "Kit/Dragon/docs/a.pdf", "Kit/readme.txt", "Kit/Stand/stand.3mf"];

  it("ask how, titled by their folder, and go up a model a request, filed in its folders", async () => {
    planUpload.mockResolvedValue(dryRunOf(folderPlan, { asks: true, default_mode: "folder" }));
    const { flow, ask, tally } = setup((config) => ({
      mode: "folder",
      paths: config.entries.map((e) => e.path),
      plan: folderPlan,
    }));
    await flow.uploadPlanned(
      paths.map((path) => entry(path)),
      tally,
    );

    // A pick's skipped archives are opened after, so the dialog counts them as such.
    expect(ask.mock.calls[0][0]).toMatchObject({
      name: "Kit",
      entries: paths.map((path) => ({ path, size: 1 })),
      opensArchives: true,
    });
    expect(sent()).toEqual([
      {
        files: ["body.stl", "a.pdf"],
        category_id: "lib/Kit",
        mode: "multiplate",
        notify: false,
        name: "Dragon",
        folders: [null, "docs"],
      },
      {
        files: ["stand.3mf"],
        category_id: "lib/Kit",
        mode: "multiplate",
        notify: false,
        name: "Stand",
        folders: [null],
      },
    ]);
    expect(tally).toMatchObject({ uploaded: 2, batched: true, refused: ["readme.txt"] });
    expect(tally.batchPrintIds).toEqual(["body.stl", "stand.3mf"]);
  });

  it("replan the ticked files with their sizes, a sign-out shown and passed on", async () => {
    planUpload.mockResolvedValueOnce(dryRunOf(folderPlan, { asks: true }));
    const { flow, ask, onUnauthorized, tally } = setup();
    await flow.uploadPlanned(
      paths.map((path) => entry(path, 2)),
      tally,
    );
    const { replan } = ask.mock.calls[0][0];

    planUpload.mockRejectedValueOnce(new UnauthorizedError());
    await expect(replan(["Kit/Stand/stand.3mf"])).rejects.toBeInstanceOf(UnauthorizedError);
    expect(planUpload).toHaveBeenLastCalledWith(["Kit/Stand/stand.3mf"], [2]);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("upload nothing when the dialog is closed", async () => {
    planUpload.mockResolvedValue(dryRunOf(folderPlan, { asks: true }));
    const { flow, tally } = setup(() => null);
    await flow.uploadPlanned(
      paths.map((path) => entry(path)),
      tally,
    );
    expect(upload).not.toHaveBeenCalled();
    expect(tally).toMatchObject({ uploaded: 0, refused: [], failed: [] });
  });

  it("tell a model the server refused from one that failed, and stop at a sign-out", async () => {
    planUpload.mockResolvedValue(dryRunOf(folderPlan, { asks: true }));
    upload.mockRejectedValueOnce(new NothingStandsAloneError("no")).mockRejectedValueOnce(new Error("Disk full"));
    const { flow, tally } = setup((config) => ({
      mode: "folder",
      paths: config.entries.map((e) => e.path),
      plan: folderPlan,
    }));
    await flow.uploadPlanned(
      paths.map((path) => entry(path)),
      tally,
    );
    expect(tally.refused).toEqual(["readme.txt", "body.stl", "a.pdf"]);
    expect(tally.failed).toEqual(["Stand (Disk full)"]);
    expect(tally.batchFailed).toEqual(["Stand (Disk full)"]);

    upload.mockRejectedValueOnce(new UnauthorizedError());
    await expect(
      flow.uploadPlanned(
        paths.map((path) => entry(path)),
        newUploadTally(),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedError);
  });
});

describe("a zip or tar", () => {
  const staged = (plan: UploadPlan, asks = false): StagedArchive => ({
    id: "s1",
    name: "dragon-kit.zip",
    entries: [
      { path: "body.stl", size: 10, kind: "mesh" },
      { path: "readme.txt", size: 2, kind: "document" },
    ],
    ...dryRunOf(plan, { asks }),
  });
  const kitPlan: UploadPlan = {
    models: [{ name: null, category: [], root: "", files: ["body.stl"] }],
    skipped: ["readme.txt"],
    counts: counts(1, 1),
  };
  const lonePick = () => {
    planUpload.mockResolvedValue(
      dryRunOf(
        { models: [], skipped: ["Downloads/dragon-kit.zip"], counts: counts(0, 1) },
        { archives: ["Downloads/dragon-kit.zip"] },
      ),
    );
    return [entry("Downloads/dragon-kit.zip")];
  };

  it("that no model takes is read on the server, filed in its folder, and followed to its end", async () => {
    stageArchive.mockResolvedValue(staged(kitPlan));
    archiveImport
      .mockResolvedValueOnce({ state: "importing", processed: 0, total: 1, prints: [], failed: [], error: null })
      .mockRejectedValueOnce(new Error("Bad gateway"))
      .mockResolvedValueOnce({
        state: "done",
        processed: 1,
        total: 1,
        prints: [printOf("dragon")],
        failed: ["readme.txt", "broken.stl"],
        error: null,
      });
    const { flow, ask, tally } = setup();
    await flow.uploadPlanned(lonePick(), tally);

    expect(upload).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    expect(importArchive).toHaveBeenCalledWith("s1", {
      entries: ["body.stl", "readme.txt"],
      mode: "one",
      category_id: "lib/Downloads",
    });
    expect(archiveImport).toHaveBeenCalledTimes(3);
    // What the plan skipped wasn't added; anything else named failed with its model.
    expect(tally).toMatchObject({ uploaded: 1, refused: ["readme.txt"], failed: ["broken.stl"], batched: false });
  });

  it("asks where it could split, and lets the staged archive go when the dialog is closed", async () => {
    stageArchive.mockResolvedValue(staged(kitPlan, true));
    const { flow, ask, tally } = setup(() => null);
    await flow.uploadPlanned(lonePick(), tally);
    expect(ask.mock.calls[0][0]).toMatchObject({ name: "dragon-kit.zip" });
    // Inside an archive, one in it is only a file.
    expect(ask.mock.calls[0][0].opensArchives).toBeUndefined();
    expect(importArchive).not.toHaveBeenCalled();
    expect(dropArchive).toHaveBeenCalledWith("s1");
    // Its library folder is made only for an import.
    expect(categoriesApi.create).not.toHaveBeenCalled();
  });

  it("holding nothing that makes a model is named, and let go", async () => {
    stageArchive.mockResolvedValue(staged({ models: [], skipped: ["readme.txt"], counts: counts(0, 1) }));
    const { flow, tally } = setup();
    await flow.uploadPlanned(lonePick(), tally);
    expect(tally.refused).toEqual(["dragon-kit.zip"]);
    expect(dropArchive).toHaveBeenCalledWith("s1");
  });

  it("that the server can't read, or whose import fails, is named with why", async () => {
    stageArchive.mockRejectedValueOnce(new Error("The file isn't a zip or tar archive"));
    const { flow, tally } = setup();
    await flow.uploadPlanned(lonePick(), tally);
    expect(tally.failed).toEqual(["dragon-kit.zip (The file isn't a zip or tar archive)"]);

    stageArchive.mockResolvedValue(staged(kitPlan));
    archiveImport.mockResolvedValue({
      state: "failed",
      processed: 0,
      total: 1,
      prints: [],
      failed: [],
      error: { detail: "Disk full" },
    });
    const next = newUploadTally();
    await flow.uploadPlanned(lonePick(), next);
    expect(next.failed).toEqual(["dragon-kit.zip (Disk full)"]);
  });

  it("whose start's answer was lost is followed when the server started it, and named failed when it didn't", async () => {
    stageArchive.mockResolvedValue(staged(kitPlan));
    importArchive.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    archiveImport
      .mockResolvedValueOnce({ state: "importing", processed: 0, total: 1, prints: [], failed: [], error: null })
      .mockResolvedValueOnce({
        state: "done",
        processed: 1,
        total: 1,
        prints: [printOf("dragon")],
        failed: [],
        error: null,
      });
    const { flow, tally } = setup();
    await flow.uploadPlanned(lonePick(), tally);
    expect(tally).toMatchObject({ uploaded: 1, failed: [] });
    expect(dropArchive).not.toHaveBeenCalled();

    importArchive.mockRejectedValueOnce(new Error("readme.md isn't in dragon-kit.zip"));
    archiveImport.mockResolvedValueOnce({
      state: "staged",
      processed: 0,
      total: 0,
      prints: [],
      failed: [],
      error: null,
    });
    const refused = newUploadTally();
    await flow.uploadPlanned(lonePick(), refused);
    expect(refused.failed).toEqual(["dragon-kit.zip (readme.md isn't in dragon-kit.zip)"]);
    expect(dropArchive).toHaveBeenCalledWith("s1");

    importArchive.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    archiveImport.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const lost = newUploadTally();
    await flow.uploadPlanned(lonePick(), lost);
    expect(lost).toMatchObject({ failed: [], unchecked: ["dragon-kit.zip"] });
  });

  it("whose import the server took, but couldn't be asked about after, is named as unchecked, not failed", async () => {
    stageArchive.mockResolvedValue(staged(kitPlan));
    archiveImport.mockRejectedValue(new Error("Bad gateway"));
    const { flow, tally } = setup();
    await flow.uploadPlanned(lonePick(), tally);
    expect(archiveImport).toHaveBeenCalledTimes(5);
    expect(tally).toMatchObject({ uploaded: 0, failed: [], unchecked: ["dragon-kit.zip"] });
  });
});

describe("two files picked under one name", () => {
  it("both go up, the later planned under a numbered name", async () => {
    planUpload.mockImplementation(async (paths) =>
      dryRunOf({
        models: paths.map((path) => ({ name: path.replace(/\.stl$/, ""), category: [], root: "", files: [path] })),
        skipped: [],
        counts: counts(paths.length),
      }),
    );
    const { flow, tally } = setup();
    await flow.uploadPlanned([entry("body.stl", 1), entry("body.stl", 2)], tally);
    expect(planUpload.mock.calls[0][0]).toEqual(["body.stl", "body (2).stl"]);
    expect(planUpload.mock.calls[0][1]).toEqual([1, 2]);
    expect(sent().map((one) => [one.files, one.name])).toEqual([
      [["body.stl"], "body"],
      [["body.stl"], "body (2)"],
    ]);
  });

  it("keep a name read from its end what it was", async () => {
    planUpload.mockResolvedValue(dryRunOf({ models: [], skipped: [], counts: counts(0) }));
    const { flow, tally } = setup();
    await flow.uploadPlanned([entry("job.gcode.3mf"), entry("job.gcode.3mf"), entry("job.gcode.3mf")], tally);
    expect(planUpload.mock.calls[0][0]).toEqual(["job.gcode.3mf", "job (2).gcode.3mf", "job (3).gcode.3mf"]);
  });
});

describe("the dialog's title", () => {
  it("is the one folder picked, or the count of files", () => {
    const files = (count: number) => `${count} files`;
    expect(pickName(["Kit/a.stl", "Kit/b/c.stl"], files)).toBe("Kit");
    expect(pickName(["a.stl", "b.stl"], files)).toBe("2 files");
    expect(pickName(["Kit/a.stl", "Other/b.stl"], files)).toBe("2 files");
  });
});
