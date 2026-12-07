import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { PENDING_STORAGE_PATH } from "../src/modelFiles/pending";
import { saveFileFromTemp } from "../src/services/printFileService";

// A model is "generative" when it came with the script it was generated from. The script is kept beside the
// model, never as one of its plates, so that is what the filter and the listing both go by.

const app = createApp();
const stamp = Date.now();
let token: string;
const auth = () => ({ Authorization: `Bearer ${token}` });

const STL =
  "solid part\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid part\n";

async function makeModel(title: string): Promise<string> {
  const res = await request(app)
    .post("/api/upload")
    .set(auth())
    .field("title", title)
    .attach("files", Buffer.from(STL), { filename: "part.stl", contentType: "model/stl" });
  expect(res.status).toBe(200);
  return res.body.prints[0].id;
}

async function attachFile(printId: string, filename: string, body: string): Promise<void> {
  const res = await request(app)
    .post(`/api/print/${printId}/files`)
    .set(auth())
    .attach("file", Buffer.from(body), { filename, contentType: "text/plain" });
  expect(res.status).toBe(200);
}

let plain: string;
let generated: string;
let withNotes: string;

describe("models that came with a generator script", () => {
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({
        displayName: "Generative Filter Test",
        email: `generative-${stamp}@example.com`,
        password: "password123",
      });
    token = res.body.token;

    plain = await makeModel(`Plain ${stamp}`);
    generated = await makeModel(`Generated ${stamp}`);
    withNotes = await makeModel(`Notes ${stamp}`);
    await attachFile(generated, "keychain_customizable.scad", "base_width = 80;\n");
    await attachFile(withNotes, "readme.txt", "printed at 0.2mm\n");
  }, 120000);

  it("names the script on the model, so a list can mark it without asking for each one's files", async () => {
    const res = await request(app).get(`/api/print/${generated}`).set(auth());
    expect(res.status).toBe(200);
    expect(res.body.generator_scripts).toEqual([
      { id: expect.any(String), filename: "keychain_customizable.scad", folder: null },
    ]);
  });

  it("leaves a model with no script, and one with an unrelated file, without any", async () => {
    const plainOut = await request(app).get(`/api/print/${plain}`).set(auth());
    const notesOut = await request(app).get(`/api/print/${withNotes}`).set(auth());

    expect(plainOut.body.generator_scripts).toEqual([]);
    expect(notesOut.body.supporting_file_count).toBe(1);
    expect(notesOut.body.generator_scripts).toEqual([]);
  });

  it("narrows the listing to them, and lists everything without the filter", async () => {
    const all = await request(app).get("/api/prints?limit=100").set(auth());
    const only = await request(app).get("/api/prints?limit=100&generative=1").set(auth());

    // The listing is the array itself; its paging is in X- headers.
    const ids = (body: { id: string }[]) => body.map((item) => item.id);
    expect(ids(all.body)).toEqual(expect.arrayContaining([plain, generated, withNotes]));
    expect(ids(only.body)).toContain(generated);
    expect(ids(only.body)).not.toContain(plain);
    expect(ids(only.body)).not.toContain(withNotes);
  });

  // OpenSCAD misses every widget on a CRLF line, so a script written on Windows would open with none of its
  // dropdowns or sliders. The importer isn't the only way one arrives: this is the attach-it-afterwards way.
  it("puts a script's line endings right however it reached the model", async () => {
    const windows = 'base_width = 80;\r\ntext_color = "green"; // [white, red, green]\r\n';
    const model = await makeModel(`Attached ${stamp}`);
    await attachFile(model, "windows.scad", windows);

    const print = (await request(app).get(`/api/print/${model}`).set(auth())).body;
    const file = await request(app).get(`/api/print/${model}/files/${print.generator_scripts[0].id}`).set(auth());
    expect(file.text).toBe('base_width = 80;\ntext_color = "green"; // [white, red, green]\n');
  });

  it("leaves a file that isn't a script exactly as it came", async () => {
    const model = await makeModel(`Notes CRLF ${stamp}`);
    await attachFile(model, "notes.txt", "one\r\ntwo\r\n");

    const print = (await request(app).get(`/api/print/${model}`).set(auth())).body;
    const files = (await request(app).get(`/api/print/${model}/files`).set(auth())).body;
    expect(print.generator_scripts).toEqual([]);
    const notes = await request(app).get(`/api/print/${model}/files/${files[0].id}`).set(auth());
    expect(notes.text).toBe("one\r\ntwo\r\n");
  });

  it("counts no script whose name starts with a dot, which the kind table calls junk, in the list or the filter", async () => {
    const model = await makeModel(`Dotted ${stamp}`);
    // As a macOS "._" copy is, kept beside a model from before, or by a way in that doesn't leave junk out (an addition
    // through the API does).
    const { userId } = await prisma.print.findUniqueOrThrow({ where: { id: model } });
    const temp = path.join(os.tmpdir(), `dotted-${stamp}.scad`);
    fs.writeFileSync(temp, "size = 10;\n");
    await saveFileFromTemp(userId, model, temp, "._generator.scad", "text/plain");

    const print = (await request(app).get(`/api/print/${model}`).set(auth())).body;
    expect(print.generator_scripts).toEqual([]);
    expect(print.supporting_files.map((file: { content_kind: string }) => file.content_kind)).toEqual(["junk"]);
    const only = await request(app).get("/api/prints?limit=100&generative=1").set(auth());
    expect(only.body.map((item: { id: string }) => item.id)).not.toContain(model);
  });

  it("counts no script still being saved", async () => {
    const model = await makeModel(`Saving ${stamp}`);
    // A save under way: its row is made before its place is claimed.
    const pending = await prisma.printFile.create({
      data: {
        printId: model,
        role: "SUPPORTING",
        filename: "Coming.scad",
        mime: "text/plain",
        size: 9,
        storagePath: PENDING_STORAGE_PATH,
      },
    });
    try {
      const print = (await request(app).get(`/api/print/${model}`).set(auth())).body;
      expect(print.generator_scripts).toEqual([]);
      const only = await request(app).get("/api/prints?limit=100&generative=1").set(auth());
      expect(only.body.map((item: { id: string }) => item.id)).not.toContain(model);
    } finally {
      await prisma.printFile.delete({ where: { id: pending.id } });
    }
  });

  it("judges a name kept before the naming rule as Customize does, in the list and the filter", async () => {
    const trailing = await makeModel(`Trailing ${stamp}`);
    const leading = await makeModel(`Leading ${stamp}`);
    // As rows from before names were normalised can be: a trailing space, and a space before a leading dot.
    const rows = [
      await prisma.printFile.create({
        data: {
          printId: trailing,
          role: "SUPPORTING",
          filename: "Box.scad ",
          mime: "text/plain",
          size: 9,
          storagePath: `legacy-${stamp}/a/Box.scad `,
        },
      }),
      await prisma.printFile.create({
        data: {
          printId: leading,
          role: "SUPPORTING",
          filename: " .Box.scad",
          mime: "text/plain",
          size: 9,
          storagePath: `legacy-${stamp}/b/ .Box.scad`,
        },
      }),
    ];
    try {
      const scripts = async (id: string) =>
        (await request(app).get(`/api/print/${id}`).set(auth())).body.generator_scripts.length > 0;
      const only = (await request(app).get("/api/prints?limit=100&generative=1").set(auth())).body.map(
        (item: { id: string }) => item.id,
      );
      expect([await scripts(trailing), only.includes(trailing)]).toEqual([true, true]);
      expect([await scripts(leading), only.includes(leading)]).toEqual([false, false]);
    } finally {
      await prisma.printFile.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
    }
  });

  it("starts as not withheld, which is what an uploaded model is", async () => {
    const res = await request(app).get(`/api/print/${plain}`).set(auth());
    expect(res.body.generator_script_withheld).toBe(false);
  });

  it("keeps a script uploaded beside the model's files, as a file rather than a plate", async () => {
    const res = await request(app)
      .post("/api/upload")
      .set(auth())
      .field("title", `Uploaded pair ${stamp}`)
      .field("mode", "multiplate")
      .attach("files", Buffer.from(STL), { filename: "part.stl", contentType: "model/stl" })
      .attach("files", Buffer.from("size = 10;\r\n"), { filename: "part.scad", contentType: "text/plain" });
    expect(res.status).toBe(200);

    const print = (await request(app).get(`/api/print/${res.body.prints[0].id}`).set(auth())).body;
    expect(print.plates.map((plate: { filename: string }) => plate.filename)).toEqual(["part.stl"]);
    expect(print.generator_scripts).toEqual([{ id: expect.any(String), filename: "part.scad", folder: null }]);
  });

  it("makes a model with no plates of a script on its own, standing on the script", async () => {
    const res = await request(app)
      .post("/api/upload")
      .set(auth())
      .field("title", `Script only ${stamp}`)
      .attach("files", Buffer.from("size = 10;\n"), { filename: "lonely.scad", contentType: "text/plain" });

    expect(res.status).toBe(200);
    const print = (await request(app).get(`/api/print/${res.body.prints[0].id}`).set(auth())).body;
    expect(print.plates).toEqual([]);
    expect(print.primary_file).toMatchObject({ role: "supporting", filename: "lonely.scad", content_kind: "script" });
    expect(print.generator_scripts).toEqual([{ id: expect.any(String), filename: "lonely.scad", folder: null }]);
  });

  it("goes by the file beside the model, not by its plates", async () => {
    // A model whose *plate* happens to be named like a script is still an ordinary model: a plate is geometry.
    const odd = await makeModel(`Odd ${stamp}`);
    const res = await request(app).get(`/api/print/${odd}`).set(auth());
    expect(res.body.generator_scripts).toEqual([]);

    const only = await request(app).get("/api/prints?limit=100&generative=1").set(auth());
    expect(only.body.map((item: { id: string }) => item.id)).not.toContain(odd);
  });
});
