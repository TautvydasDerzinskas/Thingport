import { describe, expect, it, vi } from "vitest";
import { getImportTask, startImportTask } from "../src/services/importTaskService";
import { HttpError } from "../src/utils/fileUtils";

describe("a failed import task", () => {
  it("gives the error's code, which Grab acts on (an NSFW Thingiverse Thing)", async () => {
    const id = startImportTask("user1", async () => {
      throw new HttpError(403, "This Thing is marked NSFW", "thingiverse_nsfw");
    });
    await vi.waitFor(() =>
      expect(getImportTask(id, "user1")).toEqual({
        status: "error",
        detail: "This Thing is marked NSFW",
        http_status: 403,
        code: "thingiverse_nsfw",
      }),
    );
  });

  it("answers as it always has where the error has no code", async () => {
    const id = startImportTask("user1", async () => {
      throw new HttpError(404, "Not found");
    });
    await vi.waitFor(() =>
      expect(getImportTask(id, "user1")).toEqual({ status: "error", detail: "Not found", http_status: 404 }),
    );
  });
});
