import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import request from "supertest";
import { afterAll, expect, it, vi } from "vitest";
import { profileProject, prusaProject } from "./helpers/profileProject";

// A new import's print profiles are read on their own once it has settled. The other tests keep that off
// (PROFILE_FILL_AFTER_IMPORT_MS is -1 for them, so no fill reaches a real site); here it's on, in modules loaded afresh.

afterAll(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("reads a new import's print profiles once it has settled, without the model page asking", async () => {
  vi.stubEnv("PROFILE_FILL_AFTER_IMPORT_MS", "50");
  vi.resetModules();
  const { prisma } = await import("../src/db");
  const { PROVIDERS } = await import("../src/providers/registry");
  const { createPrint } = await import("../src/services/printCreation");
  const read = vi
    .spyOn(PROVIDERS.makerworld, "profileFacts")
    .mockResolvedValue({ "333": { title: "Read on import", origin: "designer" } });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "profile-autofill-"));
  try {
    const stamp = Date.now();
    const user = await prisma.user.create({
      data: { email: `autofill-${stamp}@example.com`, displayName: "Autofill" },
    });
    const project = await profileProject(dir, "auto.3mf", "none");
    const { plates } = await createPrint(
      user.id,
      { title: `auto ${stamp}`, sourceProvider: "makerworld", sourceExternalId: `auto-${stamp}` },
      `auto ${stamp}`,
      [{ filename: "auto.3mf", tempFilePath: project, sourceInstanceId: "333" }],
      { describe: false, classify: false },
    );
    let profile: unknown = null;
    for (let i = 0; i < 50 && !profile; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      profile = (await prisma.plate.findUniqueOrThrow({ where: { id: plates[0].id } })).profile;
    }
    expect(profile).toMatchObject({
      provider: { title: "Read on import", origin: "designer" },
      file: { printer: "Bambu Lab X1 Carbon" },
    });
    expect(read).toHaveBeenCalledWith(user.id, `auto-${stamp}`, ["333"]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("reads an uploaded or consumed 3MF's slicer settings once it has settled, a zip's too", async () => {
  vi.stubEnv("PROFILE_FILL_AFTER_IMPORT_MS", "50");
  vi.resetModules();
  const { prisma } = await import("../src/db");
  const { createApp } = await import("../src/app");
  const { consumeFolder, setConsumeSettings } = await import("../src/services/consumeService");
  const app = createApp();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "profile-autofill-upload-"));
  const consume = await fs.mkdtemp(path.join(os.tmpdir(), "profile-autofill-consume-"));
  const stamp = Date.now();
  const registered = await request(app)
    .post("/api/register")
    .send({ displayName: "Uploader", email: `autofill-upload-${stamp}@example.com`, password: "password123" });
  const userId: string = registered.body.user.id;
  // A plate's stored facts, once its fill has run.
  const readFile = async (filename: string) => {
    for (let i = 0; i < 50; i++) {
      const plate = await prisma.plate.findFirst({ where: { filename, print: { userId } } });
      const profile = plate?.profile as { file?: unknown } | null | undefined;
      if (profile?.file) return profile.file;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return null;
  };
  try {
    const uploaded = await request(app)
      .post("/api/upload")
      .set({ Authorization: `Bearer ${registered.body.token}` })
      .attach("files", await profileProject(dir, "uploaded.3mf", "first"), "uploaded.3mf");
    expect(uploaded.status).toBe(200);
    expect(await readFile("uploaded.3mf")).toMatchObject({ printer: "Bambu Lab X1 Carbon" });

    await setConsumeSettings({ userId, mode: "separate" });
    await fs.copyFile(await profileProject(dir, "consumed.3mf", "none"), path.join(consume, "consumed.3mf"));
    const zip = new JSZip();
    zip.file(
      "zipped.3mf",
      await fs.readFile(await profileProject(dir, "zipped.3mf", "none", { printer: "Bambu Lab H2D" })),
    );
    await fs.writeFile(path.join(consume, "Pack.zip"), await zip.generateAsync({ type: "nodebuffer" }));
    expect(await consumeFolder(consume)).toMatchObject({ failed: [] });
    expect(await readFile("consumed.3mf")).toMatchObject({ printer: "Bambu Lab X1 Carbon" });
    expect(await readFile("zipped.3mf")).toMatchObject({ printer: "Bambu Lab H2D" });

    // Set aside as a supporting file and made a plate again, it's a new plate, read as any other.
    const auth = { Authorization: `Bearer ${registered.body.token}` };
    const pair = await request(app)
      .post("/api/upload")
      .set(auth)
      .field("mode", "multiplate")
      .attach("files", await prusaProject(dir, "again.3mf"), "again.3mf")
      .attach("files", Buffer.from("solid raw\nendsolid\n"), "raw.stl");
    expect(pair.status).toBe(200);
    const printId: string = pair.body.prints[0].id;
    expect(await readFile("again.3mf")).toMatchObject({ printer: "Original Prusa MK4S" });
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId, filename: "again.3mf" } });
    const aside = await request(app)
      .patch(`/api/print/${printId}/files/${plate.id}`)
      .set(auth)
      .send({ role: "supporting" });
    expect(aside.status).toBe(200);
    const file = await prisma.printFile.findFirstOrThrow({ where: { printId, filename: "again.3mf" } });
    const back = await request(app).patch(`/api/print/${printId}/files/${file.id}`).set(auth).send({ role: "plate" });
    expect(back.status).toBe(200);
    const again = await prisma.plate.findFirstOrThrow({ where: { printId, filename: "again.3mf" } });
    expect(again.id).not.toBe(plate.id);
    expect(await readFile("again.3mf")).toMatchObject({ printer: "Original Prusa MK4S" });
  } finally {
    await prisma.setting.deleteMany({ where: { key: { in: ["consume_mode", "consume_user_id"] } } });
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(consume, { recursive: true, force: true });
  }
});
