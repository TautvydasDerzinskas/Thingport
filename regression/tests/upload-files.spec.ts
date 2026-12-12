import { file, png, stl, text, threeMf } from "./fixtures";
import { expect, pickFiles, test } from "./helpers";

const OBJ_CUBE = text(["v 0 0 0", "v 10 0 0", "v 10 10 0", "v 0 10 0", "f 1 2 3", "f 1 3 4"].join("\n"));

test("a single STL opens for editing, named after the file, and gets a rendered thumbnail", async ({ page, api }) => {
  const before = await api.summary();
  await page.goto("/models");
  await pickFiles(page, file("Files Bracket.stl", stl()));

  await page.waitForURL(/\/models\/[^/?]+\?edit=/);
  const id = page.url().match(/\/models\/([^/?]+)/)![1];
  await expect(page.getByText('Uploaded "Files Bracket"')).toBeVisible();
  const edit = page.getByRole("dialog", { name: "Edit model" });
  await edit.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Files Bracket" })).toBeVisible();

  const print = await api.print(id);
  expect(print).toMatchObject({ name: "Files Bracket", category_id: null });
  expect(print.plates.map((p) => p.filename)).toEqual(["Files Bracket.stl"]);
  expect((await api.summary()).model_count).toBe(before.model_count + 1);

  // An STL has no embedded preview: the browser renders one and stores it as the plate thumbnail.
  await expect.poll(async () => (await api.print(id)).plates[0].thumb_url, { timeout: 30_000 }).toBeTruthy();
});

test("a 3MF uses the thumbnail embedded in it", async ({ page, api }) => {
  await page.goto("/models");
  await pickFiles(page, file("Files Gear Box.3mf", threeMf()));
  await page.waitForURL(/\/models\/[^/?]+\?edit=/);
  const id = page.url().match(/\/models\/([^/?]+)/)![1];

  // Extracted on upload, before anything renders it.
  const print = await api.print(id);
  expect(print.name).toBe("Files Gear Box");
  expect(print.plates[0].thumb_url).toBeTruthy();
  expect(print.thumb_url).toBe(print.plates[0].thumb_url);
});

test("a picture on its own makes no model, and is named as not added", async ({ page, api }) => {
  const before = await api.summary();
  await page.goto("/models");
  await pickFiles(page, file("Files Poster.png", png(), "image/png"));
  await expect(page.getByText("Files Poster.png wasn't added: it needs a model to go with")).toBeVisible({
    timeout: 30_000,
  });
  expect(page.url()).not.toMatch(/\?edit=/);
  expect((await api.summary()).model_count).toBe(before.model_count);
});

for (const [name, kind] of [
  ["Files Hook.scad", "script"],
  ["Files Bracket.f3d", "CAD file"],
] as const) {
  test(`a ${kind} on its own is a model with no plates, standing on it`, async ({ page, api }) => {
    await page.goto("/models");
    await pickFiles(page, file(name, text(kind === "script" ? "cube(10);" : "f3d")));
    await page.waitForURL(/\/models\/[^/?]+\?edit=/);
    const print = await api.print(page.url().match(/\/models\/([^/?]+)/)![1]);
    expect(print.plates).toEqual([]);
    expect(print.primary_file).toMatchObject({ role: "supporting", filename: name });
  });
}

test("a model file with its documents goes in as one model, without asking", async ({ page, api }) => {
  await page.goto("/models");
  await pickFiles(page, [file("Doc Frame.stl", stl()), file("Doc Guide.pdf", text("%PDF-1.4"), "application/pdf")]);
  await page.waitForURL(/\/models\/[^/?]+\?edit=/);
  await expect(page.getByRole("dialog", { name: /^Import / })).toHaveCount(0);
  const print = await api.print(page.url().match(/\/models\/([^/?]+)/)![1]);
  expect(print.plates.map((p) => p.filename)).toEqual(["Doc Frame.stl"]);
  expect((await api.files(print.id)).map((f) => f.filename)).toEqual(["Doc Guide.pdf"]);
});

test("several model files can become separate models", async ({ page, api }) => {
  const before = await api.summary();
  await page.goto("/models");
  await pickFiles(page, [
    file("Sep Hinge.stl", stl()),
    file("Sep Clip.3mf", threeMf()),
    file("Sep Knob.obj", OBJ_CUBE),
    file("Sep Photo.png", png(), "image/png"),
  ]);

  const dialog = page.getByRole("dialog", { name: "Import 4 files" });
  await expect(dialog.getByRole("button", { name: "One model", exact: true })).toHaveAttribute("aria-pressed", "true");
  // No folders, so no model per folder.
  await expect(dialog.getByRole("button", { name: "Per folder", exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Per file", exact: true }).click();
  await expect(dialog).toContainText("3 models · 3 plates · 1 skipped");
  await dialog.getByRole("button", { name: "Import 3 models" }).click();
  // The picture has no model to go with, so it's named as not added while the others make theirs.
  await expect(page.getByText("Sep Photo.png wasn't added: it needs a model to go with")).toBeVisible({
    timeout: 30_000,
  });
  await expect(dialog).toBeHidden();

  const prints = await api.printsNamed("Sep Hinge", "Sep Clip", "Sep Knob");
  for (const p of prints) {
    expect(p.plates).toHaveLength(1);
    expect(p.category_id).toBeNull();
  }
  expect((await api.summary()).model_count).toBe(before.model_count + 3);

  await page.goto("/models");
  for (const name of ["Sep Hinge", "Sep Clip", "Sep Knob"]) {
    await expect(page.getByRole("main").getByText(name, { exact: true })).toBeVisible();
  }
});

test("several files can become one model, model files as plates in the order picked", async ({ page, api }) => {
  const before = await api.summary();
  await page.goto("/models");
  await pickFiles(page, [
    file("Multi Lid.stl", stl()),
    file("Multi Base.3mf", threeMf()),
    file("Multi Notes.png", png(), "image/png"),
  ]);

  const dialog = page.getByRole("dialog", { name: "Import 3 files" });
  await expect(dialog).toContainText("1 model · 2 plates · 1 picture");
  await dialog.getByRole("button", { name: "Import 1 model" }).click();
  // One model, so it opens for editing like a single upload.
  await page.waitForURL(/\/models\/[^/?]+\?edit=/);
  const id = page.url().match(/\/models\/([^/?]+)/)![1];

  const print = await api.print(id);
  expect(print.name).toBe("Multi Lid");
  expect(print.plates.map((p) => p.filename)).toEqual(["Multi Lid.stl", "Multi Base.3mf"]);
  // A picture beside model files goes in the model's gallery.
  expect(await api.files(id)).toEqual([]);
  expect(print.preview_images).toHaveLength(1);
  expect((await api.summary()).model_count).toBe(before.model_count + 1);
});

test("closing the import choice uploads nothing", async ({ page, api }) => {
  const before = await api.summary();
  await page.goto("/models");
  await pickFiles(page, [file("Closed A.stl", stl()), file("Closed B.stl", stl())]);
  const dialog = page.getByRole("dialog", { name: "Import 2 files" });
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeEnabled();
  expect((await api.summary()).model_count).toBe(before.model_count);
});
