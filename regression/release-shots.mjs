#!/usr/bin/env node
// Captures the What's new pictures for a release from a running instance with a populated library, cropped to the
// thing each one is about and written as WebP into release-notes/screenshots/, named after the version:
//
//   THINGPORT_PASSWORD='…' npm --prefix regression run release-shots -- --url https://thingport.example \
//     --email me@example.com --model <id> --publish-model <id> --printed-model <id>
//
// Options, also settable as env vars:
//   --url                 THINGPORT_URL              instance to capture (required)
//   --email               THINGPORT_EMAIL            admin account to sign in with (required)
//   --password            THINGPORT_PASSWORD
//   --model               SCREENSHOT_MODEL           a model for Edit model's files, its supporting files made up in the
//                                                    browser
//   --publish-model       SCREENSHOT_PUBLISH_MODEL   a model of your own design with a description, a 3MF and a picture,
//                                                    for the publishing wizard and the generated pictures
//   --printed-model       SCREENSHOT_PRINTED_MODEL   a model with a print record, for its print history
//   --host-rules          SCREENSHOT_HOST_RULES      Chromium --host-resolver-rules, for names this machine can't resolve
//   --no-blur                                        leave addresses unblurred, on a demo instance of made-up handles
//   --version             RELEASE_SHOTS_VERSION      names the files, default the version the notes name
//   --theme               RELEASE_SHOTS_THEME        light (the default) or dark
//   --only                RELEASE_SHOTS_ONLY         comma-separated shot names, e.g. open-adapted,storage
//   --out                 RELEASE_SHOTS_OUT          output folder, default release-notes/screenshots
//   --headed                                         show the browser
//
// Shots needing something the instance doesn't have, such as a printed model, are skipped with a line saying so, and
// the rest still run. Nothing in the library is changed: dialogs and menus are only opened, the publishing wizard is
// filled in but never sent, and what a shot needs of the account that it may not have -- a model's README, parts list
// and assembly guide, partners' public rooms -- is answered in the browser. A tool's pictures are its own screenshots, converted. Email addresses are blurred. The account's
// theme and print profiles layout are switched for the run and restored afterwards.
//
// Thingport Grab's own pictures aren't covered: they come from `npm --prefix extension run screenshots`, which loads
// the built extension into a visible browser. Convert the ones you want with `sharp` as this script does.
//
// The file a shot writes is what a release-notes item then names in its `images`, e.g.
//
//   { "src": "screenshots/1.7.0-storage.webp", "caption": "Administration → Storage: what takes the disk, by kind" }
//
// so a shot added here wants an item in release-notes/latest-release-notes.json to put it in, and the other way
// round: an item naming a picture nothing captures leaves a gap in What's new. Earlier releases' shots are in this
// file's git history.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import { stubPartnerRooms, stubSupportingFiles } from "./shot-stubs.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// Only the backend has sharp, and one script isn't worth a dependency of its own here.
let sharp;
try {
  sharp = require(path.join(here, "../backend/node_modules/sharp"));
} catch {
  console.error("Needs the backend's sharp: run `npm --prefix backend install` first.");
  process.exit(1);
}

const { values: args } = parseArgs({
  options: {
    url: { type: "string" },
    email: { type: "string" },
    password: { type: "string" },
    model: { type: "string" },
    "publish-model": { type: "string" },
    "printed-model": { type: "string" },
    "host-rules": { type: "string" },
    "no-blur": { type: "boolean", default: false },
    version: { type: "string" },
    theme: { type: "string" },
    only: { type: "string" },
    out: { type: "string" },
    headed: { type: "boolean", default: false },
  },
});

const list = (value) =>
  (value || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const baseUrl = (args.url || process.env.THINGPORT_URL || "").replace(/\/+$/, "");
const email = args.email || process.env.THINGPORT_EMAIL;
const password = args.password || process.env.THINGPORT_PASSWORD;
const model = args.model || process.env.SCREENSHOT_MODEL;
const publishModel = args["publish-model"] || process.env.SCREENSHOT_PUBLISH_MODEL;
const printedModel = args["printed-model"] || process.env.SCREENSHOT_PRINTED_MODEL;
const hostRules = args["host-rules"] || process.env.SCREENSHOT_HOST_RULES;
const theme = args.theme || process.env.RELEASE_SHOTS_THEME || "light";
const only = list(args.only || process.env.RELEASE_SHOTS_ONLY);
const outDir = path.resolve(
  args.out || process.env.RELEASE_SHOTS_OUT || path.join(here, "../release-notes/screenshots"),
);

if (!baseUrl || !email || !password) {
  console.error("Needs --url, --email and THINGPORT_PASSWORD (or --password). See the header of this file.");
  process.exit(1);
}

// Wider than the README's shots: a cut-out of one panel wants room around it, not a phone-shaped column.
const VIEWPORT = { width: 1500, height: 940 };
// What a crop leaves around the thing it is about, so nothing sits hard against the edge.
const PAD = 16;
// Captured at 2x for sharpness, then down to this: What's new shows a dozen of these, and the earlier releases'
// run 30-60 kB apiece rather than the quarter of a megabyte a full-size retina crop costs.
const MAX_WIDTH = 1600;

/** Waits for the page's requests and every visible image, so no shot has half-loaded cards. */
async function settle(page, extraMs = 700) {
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page
    .waitForFunction(() => [...document.images].every((img) => img.complete), null, { timeout: 15000 })
    .catch(() => console.warn("  some images were still loading"));
  await page.waitForTimeout(extraMs);
}

async function open(page, url) {
  await page.goto(url);
  // It floats over whatever is under it, and lands in a shot that had to scroll to reach its subject.
  await page.addStyleTag({ content: '[aria-label="Back to top"] { visibility: hidden !important; }' });
  await settle(page, 0);
}

/** The box a locator covers, padded and held inside the viewport, for `clip`. */
async function clipOf(page, locator, pad = PAD) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("nothing to crop to");
  const x = Math.max(0, box.x - pad);
  const y = Math.max(0, box.y - pad);
  return {
    x,
    y,
    width: Math.min(VIEWPORT.width - x, box.width + pad * 2),
    height: Math.min(VIEWPORT.height - y, box.height + pad * 2),
  };
}

/** The box covering several boxes at once, e.g. a button and the popover it opened. */
function clipAround(boxes, pad = PAD) {
  const left = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad);
  const top = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad);
  const right = Math.min(VIEWPORT.width, Math.max(...boxes.map((b) => b.x + b.width)) + pad);
  const bottom = Math.min(VIEWPORT.height, Math.max(...boxes.map((b) => b.y + b.height)) + pad);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Everything right of the sidebar, top bar included: the page without the navigation it's always shown with. */
async function mainClip(page) {
  const main = await page.locator("main").first().boundingBox();
  if (!main) throw new Error("no main area to crop to");
  return { x: main.x, y: 0, width: VIEWPORT.width - main.x, height: VIEWPORT.height };
}

// No address, the account's own included, should end up in a published screenshot.
async function blurEmails(page) {
  await page.evaluate(() => {
    const email = /[^\s@]+@[^\s@]+\.[^\s@]+/;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (email.test(node.textContent ?? "") && node.parentElement) node.parentElement.style.filter = "blur(5px)";
    }
    for (const input of document.querySelectorAll("input, textarea")) {
      if (email.test(input.value)) input.style.filter = "blur(5px)";
    }
  });
}

/** The nearest card around a locator. */
const cardOf = (locator) => locator.locator("xpath=ancestor::*[contains(@class, 'MuiPaper-root')][1]");

/** The model's page with its ⋯ menu open at **Publish to…**, its sites listed: returns the first, MakerWorld. */
async function openPublishMenu(page) {
  await open(page, `/models/${encodeURIComponent(publishModel)}`);
  await page.getByRole("button", { name: "More actions" }).first().click();
  await page.getByRole("menuitem", { name: "Publish to…" }).click();
  const first = page.getByRole("menuitem", { name: "MakerWorld", exact: true });
  await first.waitFor();
  await settle(page, 500);
  return first;
}

/** What the wizard asks that a model doesn't say: a category, tags and a licence. Only the form changes. */
async function fillPublishDetails(page, dialog) {
  await dialog.getByRole("combobox", { name: /^Category on/ }).click();
  const categories = page.getByRole("listbox");
  await categories.waitFor();
  let picked = false;
  for (const name of [/^Fashion/, /Gadget/, /^Hobby/]) {
    const option = categories.getByRole("option", { name }).first();
    if (!picked && (await option.count())) {
      await option.click();
      picked = true;
    }
  }
  if (!picked) await categories.getByRole("option").nth(1).click();
  await addTags(dialog);
  const license = dialog.getByRole("combobox", { name: /^Licen[cs]e/ });
  if ((await license.textContent())?.trim().replace(/\u200b/g, "") === "") {
    await license.click();
    await page
      .getByRole("option", { name: /Attribution 4\.0/ })
      .first()
      .click();
  }
  await page.evaluate(() => document.activeElement?.blur());
  await page.mouse.move(VIEWPORT.width - 1, VIEWPORT.height - 1);
  await settle(page, 800);
}

async function addTags(dialog) {
  const tags = dialog.getByLabel(/^Tags/);
  for (const tag of ["keychain", "logo", "multicolour"]) {
    await tags.fill(tag);
    await tags.press("Enter");
  }
}

/** Edit model, from the model's ⋯ menu. */
async function openEditModel(page, id) {
  await open(page, `/models/${encodeURIComponent(id)}`);
  await page.getByRole("button", { name: "More actions" }).first().click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit model" });
  await dialog.getByRole("button", { name: /^Files/ }).waitFor();
  return dialog;
}

const SHOTS = [
  {
    name: "publish-menu",
    run: async (page) => {
      if (!publishModel) return { skip: "no --publish-model" };
      const sites = await openPublishMenu(page);
      const menu = page.getByRole("menu").filter({ has: sites });
      // From the main area's corner, so the model's name is in the picture, down to the last of the sites.
      const main = await page.locator("main").first().boundingBox();
      const box = await menu.boundingBox();
      const several = await menu.getByRole("menuitem", { name: "Several sites…" }).boundingBox();
      const top = { x: main.x + 8, y: 8, width: 1, height: 1 };
      return { clip: clipAround([top, { ...box, height: several.y + several.height - box.y }], 24) };
    },
  },
  {
    name: "publish-wizard",
    run: async (page) => {
      if (!publishModel) return { skip: "no --publish-model" };
      const sites = await openPublishMenu(page);
      await sites.click();
      const dialog = page.getByRole("dialog", { name: /Publish to MakerWorld/ });
      const title = dialog.getByLabel(/^Title/);
      await title.waitFor({ timeout: 30000 });
      await fillPublishDetails(page, dialog);
      return { clip: await clipOf(page, dialog) };
    },
  },
  {
    name: "publish-several",
    run: async (page) => {
      if (!publishModel) return { skip: "no --publish-model" };
      await openPublishMenu(page);
      await page.getByRole("menuitem", { name: "Several sites…" }).click();
      const dialog = page.getByRole("dialog", { name: "Publish to several sites" });
      await dialog.getByLabel(/^Title/).waitFor({ timeout: 60000 });
      // Four of the ten ticked: the others stay on show, to be ticked too.
      for (const site of ["Snapmaker Space", "MakerOnline", "NexPrint", "eufyMake", "QIDI Maker", "VoxelShare"]) {
        await dialog.getByRole("button", { name: site, exact: true }).click();
      }
      await addTags(dialog);
      await page.evaluate(() => document.activeElement?.blur());
      await settle(page, 800);
      return { clip: await clipOf(page, dialog) };
    },
  },
  {
    name: "generated-pictures",
    run: async (page) => {
      if (!publishModel) return { skip: "no --publish-model" };
      const edit = await openEditModel(page, publishModel);
      await edit.getByRole("button", { name: /^Pictures/ }).click();
      // Named by its tooltip.
      await page.getByRole("button", { name: /^Generate pictures/ }).click();
      const dialog = page.getByRole("dialog", { name: "Generate pictures" });
      await dialog.getByRole("button", { name: /^Add \d+ pictures?$/ }).waitFor();
      // Each picture is rendered on the page, on its own surface.
      await page.waitForTimeout(10000);
      return { clip: await clipOf(page, dialog) };
    },
  },
  {
    name: "rooms-on-partners",
    run: async (page) => {
      await stubPartnerRooms(page);
      await open(page, "/chats");
      await page.getByText("Rooms on partners").first().click();
      const dialog = page.getByRole("dialog", { name: /Rooms on partners/ });
      await dialog.getByText("Resin corner").waitFor();
      await settle(page, 500);
      return { clip: await clipOf(page, dialog) };
    },
  },
  {
    name: "supporting-files-add",
    run: async (page) => {
      if (!model) return { skip: "no --model" };
      await stubSupportingFiles(page, model);
      const edit = await openEditModel(page, model);
      await edit.getByRole("button", { name: /^Files/ }).click();
      const heading = edit.getByText("Supporting files", { exact: true });
      await edit.getByText("Add supporting files").waitFor();
      // A model's files come first: scrolled so its supporting files sit under the last few of them.
      await heading.evaluate((el) => {
        let box = el.parentElement;
        while (box && box.scrollHeight <= box.clientHeight + 1) box = box.parentElement;
        if (box) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 220;
      });
      await settle(page, 500);
      return { clip: await clipOf(page, edit) };
    },
  },
  {
    name: "providers",
    run: async (page) => {
      await open(page, "/admin-providers");
      // Newest first: the two sites this release adds lead the grid.
      await page.getByRole("button", { name: "Oldest", exact: true }).click();
      await page.getByRole("button", { name: "Newest", exact: true }).waitFor();
      await settle(page);
      const main = await mainClip(page);
      return { clip: { ...main, height: 520 } };
    },
  },
  {
    name: "printed",
    run: async (page) => {
      if (!printedModel) return { skip: "no --printed-model" };
      await open(page, `/models/${encodeURIComponent(printedModel)}`);
      const printed = page.getByRole("button", { name: /^Printed/ }).first();
      // Measured before the menu opens: an open menu hides the page from role queries.
      const card = await cardOf(printed).boundingBox();
      const button = await printed.boundingBox();
      await printed.click();
      const history = page.getByRole("menuitem", { name: "Print history" });
      await history.waitFor();
      await settle(page, 500);
      // The side card from its Open button down, and the menu under Printed. A record's own dialog writes its date as
      // the machine's region does, which reads wrong to half of the readers.
      const menu = await page.getByRole("menu").filter({ has: history }).boundingBox();
      const from = { x: card.x, y: button.y - 52, width: card.width, height: 1 };
      return { clip: clipAround([from, button, menu]) };
    },
  },
];

// The notes being written are what the pictures are for, so the version they name is the one to name files after.
const notesFile = path.join(here, "../release-notes/latest-release-notes.json");
const version =
  args.version ||
  process.env.RELEASE_SHOTS_VERSION ||
  (() => {
    try {
      return JSON.parse(fs.readFileSync(notesFile, "utf8")).version;
    } catch {
      return null;
    }
  })();
if (!version) {
  console.error(`Couldn't read a version from ${notesFile}; pass --version.`);
  process.exit(1);
}
const wanted = SHOTS.filter((shot) => !only.length || only.includes(shot.name));
if (only.length && !wanted.length) {
  console.error(`No shot is named ${only.join(", ")}. Shots: ${SHOTS.map((shot) => shot.name).join(", ")}.`);
  process.exit(1);
}

const browser = await chromium.launch({
  headless: !args.headed,
  args: hostRules ? [`--host-resolver-rules=${hostRules}`] : [],
});

// What puts each account's theme back at the end, newest first.
const restores = [];

/** A signed-in browser context of its own, with the run's theme on its account until the end of the run. */
async function signIn(accountEmail, accountPassword) {
  const context = await browser.newContext({
    baseURL: baseUrl,
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    locale: "en-US",
    // Self-hosted instances often run on a self-signed certificate.
    ignoreHTTPSErrors: true,
  });
  await context.addInitScript(() => {
    localStorage.setItem("thingport_language", "en");
    localStorage.setItem("thingport_sidebar_collapsed", "false");
    // A library that has lost files greets every visit with a dialog, seconds after the page loads, and an open
    // dialog takes everything behind it out of the accessibility tree -- so no shot could find what it came for.
    localStorage.setItem("thingport.missingFiles.dismissedAt", "999999");
  });
  const page = await context.newPage();
  await page.goto("/");
  await page.getByLabel("Email").fill(accountEmail);
  await page.getByLabel(/^Password/).fill(accountPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  // Not a button on the page: an instance with broken models greets you with a dialog, and a dialog hides
  // everything behind it from role queries. The session landing is what says the sign-in worked.
  await page.waitForFunction(() => !!localStorage.getItem("thingport_auth_token"), null, { timeout: 30000 });
  const token = await page.evaluate(() => localStorage.getItem("thingport_auth_token"));
  if (!token) throw new Error(`Signed in as ${accountEmail}, but couldn't read the session from the page`);

  /** Through the browser context, so a self-signed certificate is accepted the same way. */
  const api = async (method, url, body) => {
    const res = await context.request.fetch(`${baseUrl}/api${url}`, {
      method,
      headers: { Authorization: `Bearer ${token}` },
      data: body,
    });
    if (!res.ok()) throw new Error(`${method} ${url}: ${res.status()} ${await res.text()}`);
    return res.json();
  };
  const originalTheme = (await api("GET", "/settings/theme")).theme;
  // Before the theme changes, so a failure right after it still puts it back.
  restores.unshift(() =>
    api("PATCH", "/settings/theme", { theme: originalTheme }).catch((err) =>
      console.error(`Couldn't restore ${accountEmail}'s theme (${originalTheme}): ${err.message}`),
    ),
  );
  await api("PATCH", "/settings/theme", { theme });
  await page.emulateMedia({ colorScheme: theme });
  const user = JSON.parse((await page.evaluate(() => localStorage.getItem("thingport_auth_user"))) || "{}");
  const displayName = user.display_name || user.displayName;
  // Shots open the user menu by it, and an empty name would match every button.
  if (!displayName) throw new Error(`Signed in as ${accountEmail}, but couldn't read its display name from the page`);
  return { page, api, displayName };
}

let originalProfilesView;
let admin;
try {
  admin = await signIn(email, password);
  originalProfilesView = await admin.api("GET", "/settings/print-profiles-view").then(
    (settings) => settings.view,
    () => undefined,
  );
  fs.mkdirSync(outDir, { recursive: true });

  for (const shot of wanted) {
    process.stdout.write(`${shot.name}... `);
    try {
      const file = path.join(outDir, `${version}-${shot.name}.webp`);
      if (shot.from) {
        // A tool's own screenshot: already the picture its window is best shown by.
        await sharp(path.join(here, "..", shot.from))
          .resize({ width: MAX_WIDTH, withoutEnlargement: true })
          .webp({ quality: 85 })
          .toFile(file);
        console.log(`${(fs.statSync(file).size / 1024).toFixed(0)} kB, from ${shot.from}`);
        continue;
      }
      await admin.page.setViewportSize(VIEWPORT);
      const result = await shot.run(admin.page, { api: admin.api, displayName: admin.displayName });
      if (result?.skip) {
        console.log(`skipped, ${result.skip}`);
        continue;
      }
      const page = result?.page ?? admin.page;
      // Off the page, so no tooltip shows up under the pointer, unless the tooltip is what the shot is about.
      if (result?.mouse !== false) {
        const size = page.viewportSize() ?? VIEWPORT;
        await page.mouse.move(size.width - 1, size.height - 1);
      }
      await settle(page, 300);
      if (!args["no-blur"]) await blurEmails(page);
      const png = await page.screenshot(result?.clip ? { clip: result.clip } : {});
      await sharp(png).resize({ width: MAX_WIDTH, withoutEnlargement: true }).webp({ quality: 85 }).toFile(file);
      console.log(`${(fs.statSync(file).size / 1024).toFixed(0)} kB`);
    } catch (err) {
      console.log(`failed: ${err.message}`);
    } finally {
      // Twice: a dialog can open over another one.
      await admin.page.keyboard.press("Escape").catch(() => undefined);
      await admin.page.keyboard.press("Escape").catch(() => undefined);
      await admin.page.unrouteAll({ behavior: "ignoreErrors" });
    }
  }
  console.log(`Saved to ${outDir}`);
} finally {
  if (admin && originalProfilesView !== undefined) {
    await admin
      .api("PATCH", "/settings/print-profiles-view", { view: originalProfilesView })
      .catch((err) =>
        console.error(`Couldn't restore the print profiles layout (${originalProfilesView}): ${err.message}`),
      );
  }
  for (const restore of restores) await restore();
  await browser.close();
}
