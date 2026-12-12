import type { Page } from "@playwright/test";
import { file, png, stl, text, threeMf, zip } from "./fixtures";
import { expect, expectUploaded, pickFiles, test } from "./helpers";

// A picked zip is read on the server: it goes straight in where its files make one model, and asks "Import as" where
// they could make more (D4).

const zipFile = (name: string, entries: Record<string, Uint8Array>) => file(name, zip(entries), "application/zip");

function importAs(page: Page, name: string) {
  return page.getByRole("dialog", { name: `Import ${name}` });
}

const pressed = (dialog: ReturnType<typeof importAs>, mode: string) =>
  expect(dialog.getByRole("button", { name: mode, exact: true })).toHaveAttribute("aria-pressed", "true");

const filesOf = async (api: { files: (id: string) => Promise<unknown> }, id: string) =>
  ((await api.files(id)) as { filename: string; folder?: string | null }[])
    .map((f) => (f.folder ? `${f.folder}/${f.filename}` : f.filename))
    .toSorted();

test("a zip that holds one model goes straight in, named after the zip, its folders kept", async ({ page, api }) => {
  const before = await api.summary();
  await page.goto("/models");
  await pickFiles(
    page,
    zipFile("Zip Whole Kit.zip", {
      "a.stl": stl(),
      "docs/guide.pdf": text("%PDF-1.4"),
      "Zip Whole Kit/.DS_Store": text("junk"),
    }),
  );

  await page.waitForURL(/\/models\/[^/?]+\?edit=/, { timeout: 30_000 });
  await expect(page.getByRole("dialog", { name: /^Import / })).toHaveCount(0);
  const print = await api.print(page.url().match(/\/models\/([^/?]+)/)![1]);
  expect(print).toMatchObject({ name: "Zip Whole Kit", category_id: null });
  expect(print.plates.map((p) => p.filename)).toEqual(["a.stl"]);
  expect(await filesOf(api, print.id)).toEqual(["docs/guide.pdf"]);
  const after = await api.summary();
  expect(after.model_count).toBe(before.model_count + 1);
  expect(after.category_count).toBe(before.category_count);
});

test("a zip of model folders asks, starts on Per folder, and counts what it makes", async ({ page, api }) => {
  const before = await api.summary();
  await page.goto("/models");
  await pickFiles(
    page,
    zipFile("Zip Library.zip", {
      "Zip Robot/robot.stl": stl(),
      "Zip Robot/docs/manual.pdf": text("%PDF-1.4"),
      "Zip Robot/front.png": png(),
      "Zip Lamp/lamp.3mf": threeMf(),
      "readme.txt": text("not a model"),
    }),
  );

  const dialog = importAs(page, "Zip Library.zip");
  await expect(dialog).toContainText("5 of 5 selected");
  await pressed(dialog, "Per folder");
  await expect(dialog).toContainText("2 models · 2 plates · 1 supporting file · 1 picture · 1 skipped");
  await dialog.getByRole("button", { name: "1 skipped" }).click();
  await expect(dialog).toContainText("readme.txt");
  await dialog.getByRole("button", { name: "Import 2 models" }).click();
  // Named at the end, taking over from the count of models made.
  await expect(page.getByText("readme.txt wasn't added: it needs a model to go with")).toBeVisible({ timeout: 30_000 });

  const [robot, lamp] = await api.printsNamed("Zip Robot", "Zip Lamp");
  expect(robot.plates.map((p) => p.filename)).toEqual(["robot.stl"]);
  expect(await filesOf(api, robot.id)).toEqual(["docs/manual.pdf"]);
  expect(robot.preview_images.filter((p) => !p.generated)).toHaveLength(1);
  expect(lamp.plates.map((p) => p.filename)).toEqual(["lamp.3mf"]);
  expect((await api.summary()).model_count).toBe(before.model_count + 2);
});

test("Per file makes a model per model file, and a folder per directory, however deep", async ({ page, api }) => {
  const before = await api.summary();
  await page.goto("/models");
  await pickFiles(
    page,
    zipFile("Zip Each.zip", {
      "Zip Loose.stl": stl(),
      "Zip Pack/Zip Gear.3mf": threeMf(),
      "Zip Pack/Zip Render.png": png(),
      "Zip Pack/Zip Deep/Zip Deeper/Zip Bolt.stl": stl(),
    }),
  );

  const dialog = importAs(page, "Zip Each.zip");
  await dialog.getByRole("button", { name: "Per file", exact: true }).click();
  await expect(dialog).toContainText("3 models · 3 plates · 1 skipped");
  await dialog.getByRole("button", { name: "Import 3 models" }).click();
  await expect(page.getByText("Zip Render.png wasn't added: it needs a model to go with")).toBeVisible({
    timeout: 30_000,
  });

  const pack = await api.folderAt("Zip Pack");
  const deeper = await api.folderAt("Zip Pack", "Zip Deep", "Zip Deeper");
  const [loose, gear, bolt] = await api.printsNamed("Zip Loose", "Zip Gear", "Zip Bolt");
  expect(loose.category_id).toBeNull();
  expect(gear.category_id).toBe(pack!.id);
  expect(bolt.category_id).toBe(deeper!.id);
  expect(gear.plates[0].thumb_url).toBeTruthy();
  const after = await api.summary();
  expect(after.model_count).toBe(before.model_count + 3);
  expect(after.category_count).toBe(before.category_count + 3);
});

test("only the ticked files are imported, and the counts follow the ticks", async ({ page, api }) => {
  await page.goto("/models");
  await pickFiles(
    page,
    zipFile("Zip Partial.zip", { "Pick One.stl": stl(), "Pick Two.3mf": threeMf(), "Skip Me.stl": stl() }),
  );
  const dialog = importAs(page, "Zip Partial.zip");
  await dialog.getByRole("button", { name: "Per file", exact: true }).click();
  await expect(dialog).toContainText("3 models");

  await dialog.getByRole("button", { name: "Clear" }).click();
  await expect(dialog).toContainText("0 of 3 selected");
  await expect(dialog).toContainText("Tick the files to import");
  await expect(dialog.getByRole("button", { name: /^Import \d+ models?$/ })).toBeDisabled();
  await dialog.getByRole("button", { name: "Select all" }).click();
  await dialog.getByRole("checkbox", { name: /Skip Me\.stl/ }).uncheck();
  await expect(dialog).toContainText("2 of 3 selected");
  await expect(dialog).toContainText("2 models · 2 plates");
  await dialog.getByRole("button", { name: "Import 2 models" }).click();
  await expectUploaded(page, 2);

  await api.printsNamed("Pick One", "Pick Two");
  expect((await api.prints()).some((p) => p.name === "Skip Me")).toBe(false);
});

test("several zips are asked about one after another", async ({ page, api }) => {
  await page.goto("/models");
  await pickFiles(page, [
    zipFile("Queue First.zip", { "Queue One.stl": stl(), "Queue Uno.stl": stl() }),
    zipFile("Queue Second.zip", { "Queue Two.stl": stl(), "Queue Dos.stl": stl() }),
  ]);

  const first = importAs(page, "Queue First.zip");
  await first.getByRole("button", { name: "Import 1 model" }).click();
  const second = importAs(page, "Queue Second.zip");
  await second.getByRole("button", { name: "Per file", exact: true }).click();
  await second.getByRole("button", { name: "Import 2 models" }).click();
  await expectUploaded(page, 3);

  await api.printsNamed("Queue First", "Queue Two", "Queue Dos");
});

test("cancelling the choice imports nothing", async ({ page, api }) => {
  const before = await api.summary();
  await page.goto("/models");
  await pickFiles(page, zipFile("Zip Cancelled.zip", { "Never.stl": stl(), "Nor This.stl": stl() }));
  const dialog = importAs(page, "Zip Cancelled.zip");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeEnabled();
  expect((await api.summary()).model_count).toBe(before.model_count);
});

test("a file that isn't a zip, though named one, says so instead of importing", async ({ page, api }) => {
  const before = await api.summary();
  await page.goto("/models");
  await pickFiles(page, file("Zip Broken.zip", text("this is not a zip archive"), "application/zip"));
  await expect(page.getByText(/Zip Broken\.zip/).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("dialog", { name: /^Import / })).toHaveCount(0);
  expect((await api.summary()).model_count).toBe(before.model_count);
});

test("macOS archive junk is neither listed nor imported", async ({ page, api }) => {
  const before = await api.summary();
  await page.goto("/models");
  await pickFiles(
    page,
    zipFile("Zip Mac.zip", {
      "Zip Mac/Mac Part.stl": stl(),
      "Zip Mac/Mac Other.stl": stl(),
      "Zip Mac/.DS_Store": text("junk"),
      "__MACOSX/Zip Mac/._Mac Part.stl": text("resource fork"),
    }),
  );
  const dialog = importAs(page, "Zip Mac.zip");
  await expect(dialog).toContainText("2 of 2 selected");
  await dialog.getByRole("button", { name: "Per file", exact: true }).click();
  await dialog.getByRole("button", { name: "Import 2 models" }).click();
  await expectUploaded(page, 2);

  await api.printsNamed("Mac Part", "Mac Other");
  expect((await api.summary()).model_count).toBe(before.model_count + 2);
  expect(await api.folderAt("__MACOSX")).toBeUndefined();
});
