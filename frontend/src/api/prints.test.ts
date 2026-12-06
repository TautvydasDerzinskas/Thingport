import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UnauthorizedError } from "./client";
import {
  BULK_LIMIT,
  FilesRefusedError,
  PlateUploadCapabilityError,
  PICTURE_UPLOAD_BATCH,
  PlateRenameResponseError,
  PlateRenameTargetGoneError,
  PlateReorderResponseError,
  PlateSetChangedError,
  PlateUploadOutcomeUnknownError,
  PrintApiError,
  printsApi,
  UploadReceiptLookupError,
  ZipTooLargeError,
} from "./prints";

/** Answers each batch in turn; a model in `prints` went through, a status is that batch failing. */
function answerBatches(...answers: (number | { prints: { id: string }[]; skipped?: number; failed?: number })[]) {
  const answer = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => {
    const next = answers.shift();
    return Promise.resolve(
      typeof next === "number"
        ? new Response(JSON.stringify({ detail: "No" }), { status: next })
        : new Response(JSON.stringify({ skipped: 0, failed: 0, ...next }), { status: 200 }),
    );
  });
  vi.stubGlobal("fetch", answer);
  return answer;
}

describe("printsApi.bulkAssignCategory", () => {
  const ids = Array.from({ length: BULK_LIMIT + 2 }, (_, index) => `model-${index}`);

  beforeEach(() => {
    vi.stubGlobal("window", { localStorage: { getItem: () => null } });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("adds up its batches", async () => {
    const fetched = answerBatches({ prints: [{ id: "a" }], skipped: 1 }, { prints: [{ id: "b" }], failed: 1 });
    const result = await printsApi.bulkAssignCategory(ids, "category");
    const sent = fetched.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
    expect(sent.map((body) => body.print_ids)).toEqual([ids.slice(0, BULK_LIMIT), ids.slice(BULK_LIMIT)]);
    expect(sent.map((body) => body.category_id)).toEqual(["category", "category"]);
    expect(result.prints.map((print) => print.id)).toEqual(["a", "b"]);
    expect(result.skipped).toBe(1);
    expect(result.failed).toBe(1);
  });

  it("answers what went through when a later batch fails, counting the rest as failed", async () => {
    answerBatches({ prints: [{ id: "a" }], skipped: 1, failed: 1 }, 500);
    const result = await printsApi.bulkAssignCategory(ids, "category");
    expect(result.prints.map((print) => print.id)).toEqual(["a"]);
    expect(result.skipped).toBe(1);
    expect(result.failed).toBe(3);
  });

  it("throws when nothing went through", async () => {
    answerBatches(500);
    await expect(printsApi.bulkAssignCategory(ids, "category")).rejects.toThrow("No");
  });

  it("throws a 401 even after a batch went through, for the session to be renewed", async () => {
    answerBatches({ prints: [{ id: "a" }] }, 401);
    await expect(printsApi.bulkAssignCategory(ids, "category")).rejects.toBeInstanceOf(UnauthorizedError);
  });
});

describe("printsApi.downloadZip", () => {
  beforeEach(() => vi.stubGlobal("window", { localStorage: { getItem: () => null } }));

  afterEach(() => vi.unstubAllGlobals());

  const answer = (body: string, status: number) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(body, { status }))),
    );

  it("tells a zip too big to make from any other refusal", async () => {
    answer(JSON.stringify({ detail: "Too much", code: "zip_too_large" }), 413);
    await expect(printsApi.downloadZip({ print_ids: ["a"] })).rejects.toBeInstanceOf(ZipTooLargeError);
    // A 413 from something in front of the server, with no code: an ordinary failure.
    answer("Request Entity Too Large", 413);
    await expect(printsApi.downloadZip({ print_ids: ["a"] })).rejects.not.toBeInstanceOf(ZipTooLargeError);
  });
});

const uploadPrint = {
  id: "print",
  name: "Example",
  tags: [],
  preview_images: [],
  created_at: "2026-01-01T00:00:00.000Z",
  supporting_file_count: 0,
  view_count: 0,
  print_count: 0,
  is_favorite: false,
  plates: [
    {
      id: "plate",
      print_id: "print",
      filename: "file.stl",
      position: 0,
      url: "/file.stl",
      mime: "model/stl",
      size: 1,
    },
  ],
};

describe("plate uploads", () => {
  beforeEach(() => vi.stubGlobal("window", { localStorage: { getItem: () => null } }));

  afterEach(() => vi.unstubAllGlobals());

  const respond = (status: number, body: string) =>
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status })));

  it.each([408, 500, 502, 503, 504])("keeps the upload outcome unknown after HTTP %i", async (status) => {
    respond(status, "Upstream failure");
    await expect(printsApi.addPlates("print", [])).rejects.toBeInstanceOf(PlateUploadOutcomeUnknownError);
  });

  it.each([
    "The matching plate upload is still processing",
    "The plate upload claim was lost; try again",
    "Multiple plates match this upload attempt",
    "The original plate upload is no longer available",
    "The plate upload attempt has an invalid status",
    "Another file was just saved at the same path; try again",
  ])("keeps a conflicted upload unresolved when the server reports %s", async (detail) => {
    respond(409, JSON.stringify({ detail }));
    await expect(printsApi.addPlates("print", [])).rejects.toBeInstanceOf(PlateUploadOutcomeUnknownError);
  });

  it("passes on the files that couldn't go in beside the ones that did", async () => {
    const failed = [{ name: "scene.gltf", status: 400, error: "It names gone.bin, which wasn't sent" }];
    respond(200, JSON.stringify({ print: uploadPrint, added_plate_ids: [], failed }));
    await expect(printsApi.addPlates("print", [])).resolves.toEqual({
      print: uploadPrint,
      added_plate_ids: [],
      failed,
    });
  });

  it("leaves out a failure's code the server sent as null, as one it didn't send", async () => {
    const failed = [
      { name: "a.gltf", status: 400, error: "It names gone.bin, which wasn't sent", code: null },
      { name: "b.gltf", status: 503, error: "Try again", code: "operation_in_progress" },
    ];
    respond(200, JSON.stringify({ print: uploadPrint, added_plate_ids: [], failed }));
    await expect(printsApi.addPlates("print", [])).resolves.toStrictEqual({
      print: uploadPrint,
      added_plate_ids: [],
      failed: [
        { name: "a.gltf", status: 400, error: "It names gone.bin, which wasn't sent" },
        { name: "b.gltf", status: 503, error: "Try again", code: "operation_in_progress" },
      ],
    });
  });

  it("takes a model with no plates, when only supporting files went in", async () => {
    const print = { ...uploadPrint, supporting_file_count: 1, plates: [] };
    respond(200, JSON.stringify({ print, added_plate_ids: [] }));
    await expect(printsApi.addPlates("print", [])).resolves.toStrictEqual({ print, added_plate_ids: [] });
  });

  it("keeps the upload outcome unknown when a successful response cannot be decoded", async () => {
    respond(200, "Invalid JSON");
    await expect(printsApi.addPlates("print", [])).rejects.toBeInstanceOf(PlateUploadOutcomeUnknownError);
  });

  it.each([
    {},
    { print: null },
    { print: { id: "print", name: "Example", tags: [], preview_images: [], plates: [null] } },
  ])("keeps a plate upload unresolved when its successful JSON has no usable print (%j)", async (body) => {
    respond(200, JSON.stringify(body));
    await expect(printsApi.addPlates("print", [])).rejects.toBeInstanceOf(PlateUploadOutcomeUnknownError);
  });

  it("keeps an upload unresolved if a returned plate has no file URL", async () => {
    const [plate] = uploadPrint.plates;
    const print = { ...uploadPrint, plates: [{ ...plate, url: undefined }] };
    respond(200, JSON.stringify({ print, added_plate_ids: [plate.id] }));
    await expect(printsApi.addPlates("print", [])).rejects.toBeInstanceOf(PlateUploadOutcomeUnknownError);
  });

  it("accepts a valid legacy upload response without added_plate_ids", async () => {
    respond(200, JSON.stringify({ print: uploadPrint }));
    await expect(printsApi.addPlates("print", [])).resolves.toStrictEqual({ print: uploadPrint });
  });

  it("treats a validation error as a definite rejection", async () => {
    respond(400, JSON.stringify({ detail: "Invalid plate" }));
    const upload = printsApi.addPlates("print", []);
    await expect(upload).rejects.toThrow("Invalid plate");
    await expect(upload).rejects.not.toBeInstanceOf(PlateUploadOutcomeUnknownError);
  });

  it.each([
    [502, "Bad gateway"],
    [200, "Invalid JSON"],
    [200, JSON.stringify({ supported: false })],
  ])("reports a typed capability error for HTTP %i with %s", async (status, body) => {
    respond(status, body);
    await expect(printsApi.supportsIdempotentPlateUploads("print")).rejects.toBeInstanceOf(PlateUploadCapabilityError);
  });

  it("detects older servers and preserves authentication errors", async () => {
    respond(404, "Not found");
    await expect(printsApi.supportsIdempotentPlateUploads("print")).resolves.toBe(false);
    respond(200, JSON.stringify({ supported: true }));
    await expect(printsApi.supportsIdempotentPlateUploads("print")).resolves.toBe(true);
    respond(401, "Unauthorized");
    await expect(printsApi.supportsIdempotentPlateUploads("print")).rejects.toBeInstanceOf(UnauthorizedError);
  });
});

describe.each([
  { resource: "plate", resultId: "plate_id", lookup: printsApi.getPlateUploadResults },
  { resource: "preview", resultId: "image_id", lookup: printsApi.getPreviewUploadResults },
])("$resource upload receipts", ({ lookup, resultId }) => {
  beforeEach(() => vi.stubGlobal("window", { localStorage: { getItem: () => null } }));

  afterEach(() => vi.unstubAllGlobals());

  const respond = (status: number, body: string) =>
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status })));

  it("returns completed receipts even when the uploaded file has since been removed", async () => {
    const body = {
      print: uploadPrint,
      upload_results: [
        { upload_id: "first", [resultId]: "removed" },
        { upload_id: "second", [resultId]: null },
      ],
    };
    respond(200, JSON.stringify(body));
    await expect(lookup("print", ["first", "second", "pending"])).resolves.toEqual(body);
  });

  it.each([
    { print: {}, upload_results: [] },
    { print: { ...uploadPrint, id: "different" }, upload_results: [] },
    { print: uploadPrint, upload_results: {} },
    { print: uploadPrint, upload_results: [{ upload_id: "first" }] },
    { print: uploadPrint, upload_results: [{ upload_id: "other", plate_id: null, image_id: null }] },
    {
      print: uploadPrint,
      upload_results: [
        { upload_id: "first", plate_id: null, image_id: null },
        { upload_id: "first", plate_id: null, image_id: null },
      ],
    },
  ])("rejects an incomplete or inconsistent receipt response (%j)", async (body) => {
    respond(200, JSON.stringify(body));
    await expect(lookup("print", ["first"])).rejects.toBeInstanceOf(UploadReceiptLookupError);
  });

  it.each([
    [200, "Invalid JSON"],
    [502, "Bad gateway"],
  ])("returns a typed lookup error for HTTP %i with %s", async (status, body) => {
    respond(status, body);
    await expect(lookup("print", [])).rejects.toBeInstanceOf(UploadReceiptLookupError);
  });

  it("detects older servers and preserves authentication errors", async () => {
    respond(404, "Not found");
    await expect(lookup("print", [])).resolves.toBeNull();
    respond(401, "Unauthorized");
    await expect(lookup("print", [])).rejects.toBeInstanceOf(UnauthorizedError);
  });
});

describe("printsApi.renamePlates", () => {
  beforeEach(() => vi.stubGlobal("window", { localStorage: { getItem: () => null } }));

  afterEach(() => vi.unstubAllGlobals());

  const respond = (status: number, body: unknown) =>
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));
  const rename = () => printsApi.renamePlates("print", [{ plate_id: "plate", filename: "other.stl" }]);

  it("takes an older server's catch-all 404 for a server that can't swap names", async () => {
    respond(404, { detail: "Not found" });
    await expect(rename()).resolves.toBeNull();
  });

  it.each([
    ["plate_not_found", "Plate not found"],
    ["print_not_found", "Print not found"],
  ])("fails as a removed target when it answers %s", async (code, detail) => {
    respond(404, { detail, code });
    const renaming = rename();
    await expect(renaming).rejects.toBeInstanceOf(PlateRenameTargetGoneError);
    await expect(renaming).rejects.toThrow(detail);
  });

  it.each([{}, { print: { id: "print" } }])("can't confirm a rename whose model it can't read (%j)", async (body) => {
    respond(200, body);
    await expect(rename()).rejects.toBeInstanceOf(PlateRenameResponseError);
  });

  it("can't confirm a rename the server failed partway, or that got no readable answer", async () => {
    respond(500, { detail: "Internal server error" });
    await expect(rename()).rejects.toBeInstanceOf(PlateRenameResponseError);
    respond(408, { detail: "Request timed out" });
    await expect(rename()).rejects.toBeInstanceOf(PlateRenameResponseError);
    respond(409, { detail: "Storage path already exists: a/other.stl", code: "rename_unfinished" });
    await expect(rename()).rejects.toBeInstanceOf(PlateRenameResponseError);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(rename()).rejects.toBeInstanceOf(PlateRenameResponseError);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not json", { status: 200 })));
    await expect(rename()).rejects.toBeInstanceOf(PlateRenameResponseError);
  });

  it("asks for the name given and returns the renamed model", async () => {
    const renamed = { ...uploadPrint, plates: [{ ...uploadPrint.plates[0], filename: "other.stl" }] };
    respond(200, { print: renamed });
    await expect(rename()).resolves.toEqual({ print: renamed });
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/print\/print\/plates\/rename$/);
    expect(JSON.parse(String(init.body))).toEqual({ renames: [{ plate_id: "plate", filename: "other.stl" }] });
  });

  it("reads a plate's folder only as a name, none, or absent, as an older server sends", async () => {
    const withFolder = (folder: unknown) => ({
      print: { ...uploadPrint, plates: [{ ...uploadPrint.plates[0], folder }] },
    });
    respond(200, withFolder(42));
    await expect(rename()).rejects.toBeInstanceOf(PlateRenameResponseError);
    respond(200, withFolder("parts"));
    await expect(rename()).resolves.toMatchObject({ print: { plates: [{ folder: "parts" }] } });
    respond(200, withFolder(null));
    await expect(rename()).resolves.toBeTruthy();
  });
});

describe("printsApi.addPreviewImages", () => {
  beforeEach(() => vi.stubGlobal("window", { localStorage: { getItem: () => null } }));

  afterEach(() => vi.unstubAllGlobals());

  it("sends more pictures than the server holds in memory in batches, ids in the files' order", async () => {
    const sent: { files: number; ids: string[] }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const form = init.body as FormData;
        const ids = form.getAll("upload_ids").map(String);
        sent.push({ files: form.getAll("files").length, ids });
        return new Response(JSON.stringify({ print: uploadPrint, added_image_ids: ids.map((id) => `image-${id}`) }), {
          status: 200,
        });
      }),
    );
    // 20 a request, the backend's PICTURE_UPLOAD_MAX_FILES.
    expect(PICTURE_UPLOAD_BATCH).toBe(20);
    const files = Array.from({ length: 25 }, (_, at) => new File(["x"], `${at}.png`));
    const keys = files.map((_, at) => `key-${at}`);

    const result = await printsApi.addPreviewImages("print", files, keys);

    expect(sent.map((batch) => batch.files)).toEqual([20, 5]);
    expect(sent.flatMap((batch) => batch.ids)).toEqual(keys);
    expect(result.added_image_ids).toEqual(keys.map((key) => `image-${key}`));
  });

  it("gives no ids when a batch answers for fewer pictures than it sent", async () => {
    let batch = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const ids = (init.body as FormData).getAll("upload_ids").map(String);
        // The first batch answers for 19 of its 20, the second for two: 21 ids in all, as many as the files.
        const answered = batch++ === 0 ? ids.slice(0, 19) : [...ids, "extra"];
        return new Response(
          JSON.stringify({ print: uploadPrint, added_image_ids: answered.map((id) => `image-${id}`) }),
          { status: 200 },
        );
      }),
    );
    const files = Array.from({ length: 21 }, (_, at) => new File(["x"], `${at}.png`));

    const result = await printsApi.addPreviewImages(
      "print",
      files,
      files.map((_, at) => `key-${at}`),
    );

    expect(result).toEqual({ print: uploadPrint });
  });

  it("sends them to the plain route, without keys, to a server from before the keyed one", async () => {
    const posts: { url: string; ids: string[] }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!init?.method) return new Response(JSON.stringify(uploadPrint), { status: 200 });
        posts.push({ url, ids: (init.body as FormData).getAll("upload_ids").map(String) });
        return url.endsWith("/idempotent")
          ? new Response(JSON.stringify({ detail: "Not found" }), { status: 404 })
          : new Response(JSON.stringify({ print: uploadPrint, added_image_ids: ["image-1"] }), { status: 200 });
      }),
    );
    const result = await printsApi.addPreviewImages("print", [new File(["x"], "a.png")], ["key-1"]);
    expect(posts).toEqual([
      { url: expect.stringMatching(/\/preview-images\/idempotent$/), ids: ["key-1"] },
      { url: expect.stringMatching(/\/preview-images$/), ids: [] },
    ]);
    expect(result.added_image_ids).toEqual(["image-1"]);
  });

  it("keeps a keyed 404 when the model itself is gone, sending nothing more", async () => {
    const posts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method) posts.push(url);
        return new Response(JSON.stringify({ detail: "Print not found" }), { status: 404 });
      }),
    );
    await expect(printsApi.addPreviewImages("print", [new File(["x"], "a.png")], ["key-1"])).rejects.toMatchObject({
      status: 404,
    });
    expect(posts).toHaveLength(1);
  });

  it("says when each batch is stored", async () => {
    let batch = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        batch++ === 0
          ? new Response(JSON.stringify({ print: uploadPrint, added_image_ids: [] }), { status: 200 })
          : new Response(JSON.stringify({ detail: "A picture is larger than 8 MB" }), { status: 413 }),
      ),
    );
    const files = Array.from({ length: 21 }, (_, at) => new File(["x"], `${at}.png`));
    const stored = vi.fn<(storedFiles: number, landed: { print: unknown }) => void>();

    await expect(printsApi.addPreviewImages("print", files, undefined, stored)).rejects.toMatchObject({ status: 413 });
    // With that batch's answer: its model, the slots left out as they don't match its files.
    expect(stored).toHaveBeenCalledExactlyOnceWith(20, { print: uploadPrint });
  });
});

describe("printsApi.renamePlate", () => {
  beforeEach(() => vi.stubGlobal("window", { localStorage: { getItem: () => null } }));

  afterEach(() => vi.unstubAllGlobals());

  const respond = (status: number, body: unknown) =>
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));
  const rename = () => printsApi.renamePlate("print", "plate", "other.stl");

  it("reads its answer as the batch rename does", async () => {
    respond(200, {});
    await expect(rename()).rejects.toBeInstanceOf(PlateRenameResponseError);
    respond(404, { detail: "Plate not found" });
    await expect(rename()).rejects.toBeInstanceOf(PlateRenameTargetGoneError);
    respond(409, { detail: "Storage path already exists: a/other.stl", code: "rename_unfinished" });
    await expect(rename()).rejects.toBeInstanceOf(PlateRenameResponseError);
    respond(400, { detail: "Keep the file's original extension" });
    const refused = rename();
    await expect(refused).rejects.toThrow("Keep the file's original extension");
    await expect(refused).rejects.not.toBeInstanceOf(PlateRenameResponseError);
    const renamed = { ...uploadPrint, plates: [{ ...uploadPrint.plates[0], filename: "other.stl" }] };
    respond(200, { print: renamed });
    await expect(rename()).resolves.toEqual({ print: renamed });
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/print\/print\/plate\/plate\/rename$/);
    expect(JSON.parse(String(init.body))).toEqual({ filename: "other.stl" });
  });
});

describe("printsApi.reorderPlates", () => {
  beforeEach(() => vi.stubGlobal("window", { localStorage: { getItem: () => null } }));

  afterEach(() => vi.unstubAllGlobals());

  const respond = (status: number, body: unknown) =>
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));

  it("can't confirm a reorder whose model it can't read, and takes an older server's answer without one", async () => {
    respond(200, { print: {} });
    await expect(printsApi.reorderPlates("print", ["plate"])).rejects.toBeInstanceOf(PlateReorderResponseError);
    respond(200, {});
    await expect(printsApi.reorderPlates("print", ["plate"])).resolves.toEqual({});
    respond(200, { print: uploadPrint });
    await expect(printsApi.reorderPlates("print", ["plate"])).resolves.toEqual({ print: uploadPrint });
  });

  it("tells another editor's added or removed plate from a list it got wrong", async () => {
    const detail = "plate_ids must contain exactly the print's current plate ids";
    respond(400, { detail, code: "plate_set_changed" });
    await expect(printsApi.reorderPlates("print", ["plate"])).rejects.toBeInstanceOf(PlateSetChangedError);
    respond(400, { detail: "plate_ids lists a plate twice" });
    const wrong = printsApi.reorderPlates("print", ["plate", "plate"]);
    await expect(wrong).rejects.toThrow("plate_ids lists a plate twice");
    await expect(wrong).rejects.not.toBeInstanceOf(PlateSetChangedError);
    await expect(wrong).rejects.not.toBeInstanceOf(PlateReorderResponseError);
  });

  it("can't confirm a reorder that met a failure or a timeout, or got no answer", async () => {
    for (const status of [500, 502, 408]) {
      respond(status, { detail: "Something went wrong" });
      await expect(printsApi.reorderPlates("print", ["plate"])).rejects.toBeInstanceOf(PlateReorderResponseError);
    }
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(printsApi.reorderPlates("print", ["plate"])).rejects.toBeInstanceOf(PlateReorderResponseError);
  });
});

describe("printsApi.changeFile", () => {
  beforeEach(() => vi.stubGlobal("window", { localStorage: { getItem: () => null } }));

  afterEach(() => vi.unstubAllGlobals());

  it("keeps an error's status and code, so a rename saved but not yet moved can be sent again", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: "Saved; its file couldn't be moved yet", code: "rename_unfinished" }), {
          status: 409,
        }),
      ),
    );
    const sent = printsApi.changeFile("print", "file", { name: "arm.stl" });
    await expect(sent).rejects.toBeInstanceOf(PrintApiError);
    await expect(sent).rejects.toMatchObject({
      status: 409,
      code: "rename_unfinished",
      message: "Saved; its file couldn't be moved yet",
    });
  });
});

describe("printsApi.addFiles", () => {
  beforeEach(() => vi.stubGlobal("window", { localStorage: { getItem: () => null } }));

  afterEach(() => vi.unstubAllGlobals());

  const respond = (status: number, code?: string) =>
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: "No", code }), { status })));
  const file = () => new File(["x"], "notes.txt");

  it("calls a 4xx a refusal, but not a timeout or a server error, which may have saved them", async () => {
    respond(400);
    await expect(printsApi.addFiles("print", [file()])).rejects.toBeInstanceOf(FilesRefusedError);
    // With the server's code, so a key used for other files can be told apart.
    respond(409, "operation_key_reused");
    await expect(printsApi.addFiles("print", [file()])).rejects.toMatchObject({ code: "operation_key_reused" });
    for (const status of [408, 500, 502]) {
      respond(status);
      const sent = printsApi.addFiles("print", [file()]);
      await expect(sent).rejects.toThrow("No");
      await expect(sent).rejects.not.toBeInstanceOf(FilesRefusedError);
    }
  });

  it("doesn't call a repeat answered while its first try is still under way a refusal, as that one can still save", async () => {
    const coded = (code: string) =>
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: "Busy", code }), { status: 409 })),
      );
    coded("operation_in_progress");
    const sent = printsApi.addFiles("print", [file()], { opId: "op" });
    await expect(sent).rejects.toThrow("Busy");
    await expect(sent).rejects.not.toBeInstanceOf(FilesRefusedError);
    coded("operation_key_reused");
    await expect(printsApi.addFiles("print", [file()], { opId: "op" })).rejects.toBeInstanceOf(FilesRefusedError);
    // A 409 whose code can't be read, from something in between: it could be that first try's.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>Conflict</html>", { status: 409 })));
    await expect(printsApi.addFiles("print", [file()], { opId: "op" })).rejects.not.toBeInstanceOf(FilesRefusedError);
  });
});
