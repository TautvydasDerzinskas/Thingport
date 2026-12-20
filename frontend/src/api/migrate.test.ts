import { afterEach, describe, expect, it, vi } from "vitest";
import { migrateApi } from "./migrate";

afterEach(() => {
  vi.unstubAllGlobals();
});

function answer(status: number, body: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(body, { status })),
  );
}

describe("a Migrate request a web server refuses as too large", () => {
  it("is too_big when Thingport's own web server refuses it, saying why in JSON", async () => {
    answer(413, JSON.stringify({ detail: "This upload is larger than 512 MB.", code: "upload_too_large" }));
    await expect(migrateApi.list()).rejects.toMatchObject({ code: "too_big", status: 413 });
  });

  it("is too_big when a proxy in front refuses it with a page of its own", async () => {
    answer(413, "<html><body><center>413 Request Entity Too Large</center></body></html>");
    await expect(migrateApi.list()).rejects.toMatchObject({ code: "too_big", status: 413 });
  });

  it("keeps the backend's own code for any other refusal", async () => {
    answer(409, JSON.stringify({ detail: "Not yet", code: "not_ready" }));
    await expect(migrateApi.list()).rejects.toMatchObject({ code: "not_ready", status: 409, message: "Not yet" });
  });
});
