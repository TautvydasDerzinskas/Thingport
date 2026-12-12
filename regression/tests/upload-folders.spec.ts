import path from "node:path";
import type { Page } from "@playwright/test";
import { png, stl, text, threeMf, writeTree, zip } from "./fixtures";
import { expect, expectUploaded, pickFolder, test } from "./helpers";

function importAs(page: Page, name: string) {
  return page.getByRole("dialog", { name: `Import ${name}` });
}

const pressed = (dialog: ReturnType<typeof importAs>, mode: string) =>
  expect(dialog.getByRole("button", { name: mode, exact: true })).toHaveAttribute("aria-pressed", "true");

async function dashboardCount(page: Page, label: string) {
  await page.goto("/");
  const card = page
    .getByRole("main")
    .locator(".MuiPaper-root")
    .filter({ has: page.getByText(label, { exact: true }) });
  return Number(await card.getByRole("heading", { level: 3 }).textContent());
}

test("Per folder: each folder becomes one model, model files as plates, images as photos, the rest kept", async ({
  page,
  api,
}, testInfo) => {
  const dir = writeTree(path.join(testInfo.outputPath(), "Fold Library"), {
    "Fold Robot/robot body.stl": stl(),
    "Fold Robot/robot arm.3mf": threeMf(),
    "Fold Robot/b-side.png": png([10, 200, 10]),
    "Fold Robot/a-front.png": png([200, 10, 10]),
    "Fold Robot/notes.txt": text("print at 0.2mm"),
    "Fold Robot/manual.pdf": text("%PDF-1.4 not really"),
    "Fold Robot/.DS_Store": text("junk"),
    "Fold Robot/Thumbs.db": text("junk"),
    "Fold Vase/vase.stl": stl(),
    "Sub/readme.txt": text("no model here"),
    "Sub/Deeper/Fold Lamp/lamp.3mf": threeMf(),
    "Sub/Deeper/Fold Lamp/cover.png": png(),
  });
  const modelsBefore = await dashboardCount(page, "Models");
  const foldersBefore = await dashboardCount(page, "Categories & folders");

  await pickFolder(page, dir);
  // System files are dropped before anything is counted; three folders hold a model, so it starts on Per folder.
  const dialog = importAs(page, "Fold Library");
  await expect(dialog).toContainText("10 of 10 selected");
  await pressed(dialog, "Per folder");
  await expect(dialog).toContainText("3 models · 4 plates · 2 supporting files · 3 pictures · 1 skipped");
  await dialog.getByRole("button", { name: "Import 3 models" }).click();
  // Named at the end, taking over from the count of models made.
  await expect(page.getByText("readme.txt wasn't added: it needs a model to go with")).toBeVisible({ timeout: 30_000 });

  // The picked folder and the folders above each model become folders; model folders don't.
  const library = await api.folderAt("Fold Library");
  const deeper = await api.folderAt("Fold Library", "Sub", "Deeper");
  expect(library?.kind).toBe("folder");
  expect(deeper?.kind).toBe("folder");
  expect(await api.folderAt("Fold Library", "Fold Robot")).toBeUndefined();

  const [robot, vase, lamp] = await api.printsNamed("Fold Robot", "Fold Vase", "Fold Lamp");
  expect(robot.name).toBe("Fold Robot");
  expect(robot.category_id).toBe(library!.id);
  expect(robot.plates.map((p) => p.filename)).toEqual(["robot arm.3mf", "robot body.stl"]);
  expect(robot.preview_images.filter((p) => !p.generated)).toHaveLength(2);
  expect(robot.supporting_file_count).toBe(2);
  expect((await api.files(robot.id)).map((f) => f.filename).toSorted()).toEqual(["manual.pdf", "notes.txt"]);

  expect(vase.category_id).toBe(library!.id);
  expect(vase.plates.map((p) => p.filename)).toEqual(["vase.stl"]);
  // No image of its own; the preview the backend may already have rendered for it doesn't count.
  expect(vase.preview_images.filter((p) => !p.generated)).toEqual([]);

  expect(lamp.category_id).toBe(deeper!.id);
  expect(lamp.plates[0].thumb_url).toBeTruthy();
  expect(lamp.preview_images.filter((p) => !p.generated)).toHaveLength(1);

  expect(await dashboardCount(page, "Models")).toBe(modelsBefore + 3);
  expect(await dashboardCount(page, "Categories & folders")).toBe(foldersBefore + 3);

  // The tree is browsable from the Models page.
  await page.goto("/models");
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "Folders", exact: true }).click();
  await expect(main.getByRole("heading", { name: "Folders", level: 6 })).toBeVisible();
  await main.getByRole("button", { name: "Fold Library", exact: true }).click();
  await expect(main.getByText("Fold Robot", { exact: true })).toBeVisible();
  await expect(main.getByText("Fold Vase", { exact: true })).toBeVisible();
  await main.getByRole("button", { name: "Sub", exact: true }).click();
  await main.getByRole("button", { name: "Deeper", exact: true }).click();
  await expect(main.getByText("Fold Lamp", { exact: true })).toBeVisible();
});

test("Per file: each model file is its own model, with every directory a folder", async ({ page, api }, testInfo) => {
  const dir = writeTree(path.join(testInfo.outputPath(), "Fold Each"), {
    "Parts/Each One.stl": stl(),
    "Parts/Each Two.3mf": threeMf(),
    "Parts/Each Pic.png": png(),
    "Parts/info.txt": text("skipped"),
    "Parts/Nested/Each Three.stl": stl(),
  });
  const before = await api.summary();

  await page.goto("/models");
  await pickFolder(page, dir);
  const dialog = importAs(page, "Fold Each");
  await dialog.getByRole("button", { name: "Per file", exact: true }).click();
  await expect(dialog).toContainText("3 models · 3 plates · 2 skipped");
  await dialog.getByRole("button", { name: "Import 3 models" }).click();
  // A picture or a text file makes no model on its own, so they're named as not added while the model files make theirs.
  await expect(page.getByText("Each Pic.png, info.txt weren't added: they need a model to go with")).toBeVisible({
    timeout: 30_000,
  });

  const parts = await api.folderAt("Fold Each", "Parts");
  const nested = await api.folderAt("Fold Each", "Parts", "Nested");
  const [one, two, three] = await api.printsNamed("Each One", "Each Two", "Each Three");
  expect([one, two].map((p) => p.category_id)).toEqual([parts!.id, parts!.id]);
  expect(three.category_id).toBe(nested!.id);
  for (const p of [one, two, three]) expect(p.plates).toHaveLength(1);

  const after = await api.summary();
  expect(after.model_count).toBe(before.model_count + 3);
  expect(after.category_count).toBe(before.category_count + 3);
});

test("model files directly in the picked folder make that folder the model", async ({ page, api }, testInfo) => {
  const dir = writeTree(path.join(testInfo.outputPath(), "Fold Single"), {
    "top.stl": stl(),
    "bottom.3mf": threeMf(),
    "photo.png": png(),
  });
  const before = await api.summary();

  await page.goto("/models");
  await pickFolder(page, dir);
  const dialog = importAs(page, "Fold Single");
  await pressed(dialog, "One model");
  await expect(dialog).toContainText("1 model · 2 plates · 1 picture");
  await dialog.getByRole("button", { name: "Import 1 model" }).click();
  await page.waitForURL(/\/models\/[^/?]+\?edit=/);

  const print = await api.print(page.url().match(/\/models\/([^/?]+)/)![1]);
  expect(print).toMatchObject({ name: "Fold Single", category_id: null });
  expect(print.plates.map((p) => p.filename)).toEqual(["bottom.3mf", "top.stl"]);
  expect(print.preview_images.filter((p) => !p.generated)).toHaveLength(1);
  const after = await api.summary();
  expect(after.model_count).toBe(before.model_count + 1);
  expect(after.category_count).toBe(before.category_count);
});

test("uploading the same tree again reuses its folders", async ({ page, api }, testInfo) => {
  const dir = writeTree(path.join(testInfo.outputPath(), "Fold Again"), { "Again Thing/thing.stl": stl() });

  for (const round of [1, 2]) {
    await page.goto("/models");
    const before = await api.summary();
    // One model in it: nothing to ask.
    await pickFolder(page, dir);
    await page.waitForURL(/\/models\/[^/?]+\?edit=/);
    const after = await api.summary();
    expect(after.model_count).toBe(before.model_count + 1);
    expect(after.category_count).toBe(before.category_count + (round === 1 ? 1 : 0));
  }

  const folder = await api.folderAt("Fold Again");
  const copies = (await api.prints()).filter((p) => p.name.startsWith("Again Thing"));
  expect(copies.map((p) => p.category_id)).toEqual([folder!.id, folder!.id]);
  // Same folder, so the second one gets a distinct name.
  expect(copies.map((p) => p.name).toSorted()).toEqual(["Again Thing", "Again Thing (2)"]);
});

test("a zip beside a model's files is kept with it; one no model takes is opened into its folder", async ({
  page,
  api,
}, testInfo) => {
  const dir = writeTree(path.join(testInfo.outputPath(), "Fold Zipped"), {
    "Kit/kit base.stl": stl(),
    "Kit/sources.zip": zip({ "source.f3d": text("f3d") }),
    "Lamp/lamp.stl": stl(),
    "Downloads/parts.zip": zip({ "Zipped Gear.stl": stl(), "Pins/Zipped Pin.3mf": threeMf() }),
  });

  await page.goto("/models");
  await pickFolder(page, dir);
  const folders = importAs(page, "Fold Zipped");
  await pressed(folders, "Per folder");
  // The zip no model takes is opened after, so it's counted as one to open, not skipped.
  await expect(folders).toContainText("2 models · 1 archive to open · 2 plates · 1 supporting file");
  await folders.getByRole("button", { name: "Import 2 models" }).click();
  // Then the zip no model took, read on the server, asks about its own files.
  const parts = importAs(page, "parts.zip");
  await parts.getByRole("button", { name: "Per file", exact: true }).click();
  await parts.getByRole("button", { name: "Import 2 models" }).click();
  await expectUploaded(page, 4);

  const zipped = await api.folderAt("Fold Zipped");
  const downloads = await api.folderAt("Fold Zipped", "Downloads");
  const pins = await api.folderAt("Fold Zipped", "Downloads", "Pins");
  const [kit, gear, pin] = await api.printsNamed("Kit", "Zipped Gear", "Zipped Pin");
  await api.printsNamed("Lamp");
  expect(kit.category_id).toBe(zipped!.id);
  expect(kit.plates.map((p) => p.filename)).toEqual(["kit base.stl"]);
  expect((await api.files(kit.id)).map((f) => f.filename)).toEqual(["sources.zip"]);
  expect(gear.category_id).toBe(downloads!.id);
  expect(pin.category_id).toBe(pins!.id);
});

test("a folder of only images makes no model, each image refused by name, without asking", async ({
  page,
  api,
}, testInfo) => {
  const dir = writeTree(path.join(testInfo.outputPath(), "Fold Gallery"), {
    "Shots/Gallery A.png": png([0, 0, 255]),
    "Shots/Gallery B.png": png([255, 0, 0]),
  });
  const before = await api.summary();

  await page.goto("/models");
  await pickFolder(page, dir);
  // Named in the order the folder was read, which the system decides.
  const refused = page.getByText(
    /^(Gallery A\.png, Gallery B\.png|Gallery B\.png, Gallery A\.png) weren't added: they need a model to go with$/,
  );
  await expect(refused).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await api.summary()).model_count).toBe(before.model_count);
});
