import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

// A 1 MB limit, so a file over it is small enough to send. config.ts reads it on load, so it's hoisted.
vi.hoisted(() => {
  process.env.IMPORT_MAX_MB = "1";
});

import { createApp } from "../src/app";
import { importMaxMb } from "../src/config";
import { prisma } from "../src/db";
import { sayingWhyRefused } from "../src/uploadMiddleware";
import { HttpError } from "../src/utils/fileUtils";
import { useStorageKit } from "./harness";

const MB = 1024 * 1024;

describe("importMaxMb", () => {
  it("is 512 when neither setting is given", () => {
    expect(importMaxMb({})).toBe(512);
    expect(importMaxMb({ UPLOAD_MAX_MB: "", IMPORT_MAX_MB: " " })).toBe(512);
  });

  it("takes UPLOAD_MAX_MB, the setting compose gives the web server too", () => {
    expect(importMaxMb({ UPLOAD_MAX_MB: "2048" })).toBe(2048);
  });

  it("lets IMPORT_MAX_MB, the older name, win", () => {
    expect(importMaxMb({ UPLOAD_MAX_MB: "2048", IMPORT_MAX_MB: "100" })).toBe(100);
  });

  it("ignores a value that isn't a whole number from 1 up, as the web server does", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const bad of ["0", "-5", "1.5", "2048m", "lots", "1234567890"]) {
        expect(importMaxMb({ UPLOAD_MAX_MB: bad })).toBe(512);
        expect(importMaxMb({ IMPORT_MAX_MB: bad, UPLOAD_MAX_MB: "64" })).toBe(64);
      }
    } finally {
      warn.mockRestore();
    }
  });
});

/** A route behind `sayingWhyRefused`, answering errors as the app's own handler does. */
function appWith(limitBytes: number, maxMb: number) {
  const app = express();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: limitBytes } });
  app.post("/upload", sayingWhyRefused(upload.array("files", 2), maxMb), (_req, res) => {
    res.json({ ok: true });
  });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) res.status(err.status).json({ detail: err.message, code: err.code });
    else res.status(500).json({ detail: "Internal server error" });
  });
  return app;
}

describe("sayingWhyRefused", () => {
  it("answers a file over the limit with a 413 naming it, the limit and the setting", async () => {
    const res = await request(appWith(10, 3)).post("/upload").attach("files", Buffer.alloc(11), "Big Vase.stl");
    expect(res.status).toBe(413);
    expect(res.body.code).toBe("file_too_large");
    expect(res.body.detail).toBe(
      "Big Vase.stl is larger than 3 MB, the most this Thingport instance takes for one file. " +
        "An admin can raise it with UPLOAD_MAX_MB.",
    );
  });

  it("answers multer's other refusals with a 400 rather than a 500", async () => {
    const res = await request(appWith(10, 3))
      .post("/upload")
      .attach("files", Buffer.alloc(1), "a.stl")
      .attach("files", Buffer.alloc(1), "b.stl")
      .attach("files", Buffer.alloc(1), "c.stl");
    expect(res.status).toBe(400);
  });

  it("lets a file within the limit through", async () => {
    const res = await request(appWith(10, 3)).post("/upload").attach("files", Buffer.alloc(10), "Fits.stl");
    expect(res.status).toBe(200);
  });
});

describe("an upload over the limit", () => {
  const app = createApp();
  const kit = useStorageKit(app);

  it("is refused with the reason, and leaves no model", async () => {
    const owner = await kit.user();
    const res = await request(app)
      .post("/api/upload")
      .set(owner.auth)
      .attach("files", Buffer.alloc(MB + 1), "Huge.stl");
    expect(res.status).toBe(413);
    expect(res.body).toEqual({
      detail:
        "Huge.stl is larger than 1 MB, the most this Thingport instance takes for one file. " +
        "An admin can raise it with UPLOAD_MAX_MB.",
      code: "file_too_large",
    });
    expect(await prisma.print.count({ where: { userId: owner.id } })).toBe(0);
  });
});
