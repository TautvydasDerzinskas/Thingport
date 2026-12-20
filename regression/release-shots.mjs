#!/usr/bin/env node
// Captures the What's new pictures for a release from a running instance with a populated library, cropped to the
// thing each one is about and written as WebP into release-notes/screenshots/, named after the version:
//
//   THINGPORT_PASSWORD='…' npm --prefix regression run release-shots -- --url https://thingport.example \
//     --email me@example.com --model <id> --studio-design <id>
//
// Options, also settable as env vars:
//   --url                 THINGPORT_URL              instance to capture (required)
//   --email               THINGPORT_EMAIL            admin account to sign in with (required)
//   --password            THINGPORT_PASSWORD
//   --model               SCREENSHOT_MODEL           a model whose supporting files are shown, made up in the browser
//   --studio-design       SCREENSHOT_STUDIO_DESIGN   a Studio design to show the side panels arranged around
//   --host-rules          SCREENSHOT_HOST_RULES      Chromium --host-resolver-rules, for names this machine can't resolve
//   --no-blur                                        leave addresses unblurred, on a demo instance of made-up handles
//   --version             RELEASE_SHOTS_VERSION      names the files, default the version the notes name
//   --theme               RELEASE_SHOTS_THEME        light (the default) or dark
//   --only                RELEASE_SHOTS_ONLY         comma-separated shot names, e.g. open-adapted,storage
//   --out                 RELEASE_SHOTS_OUT          output folder, default release-notes/screenshots
//   --decor               RELEASE_SHOTS_DECOR        a seasonal decoration drawn into each picture: winter (shot-decor.mjs)
//   --headed                                         show the browser
//
// Shots needing something the instance doesn't have, such as a Studio design, are skipped with a line saying so, and
// the rest still run. Nothing in the library is changed: dialogs and menus are only opened, an upload is only planned
// (its import and Free up space's clean-up are turned away in the browser), and what a shot needs that the instance
// may not have -- a model's supporting files, missing ones, a two-container setup -- is answered in the browser. Email
// addresses are blurred. The account's theme and print profiles layout are switched for the run and restored afterwards.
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
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import { stubSiteFiles } from "./shot-stubs.mjs";
import { DECORS, decorate } from "./shot-decor.mjs";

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
    "studio-design": { type: "string" },
    "host-rules": { type: "string" },
    "no-blur": { type: "boolean", default: false },
    version: { type: "string" },
    theme: { type: "string" },
    only: { type: "string" },
    out: { type: "string" },
    decor: { type: "string" },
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
const studioDesign = args["studio-design"] || process.env.SCREENSHOT_STUDIO_DESIGN;
const hostRules = args["host-rules"] || process.env.SCREENSHOT_HOST_RULES;
const theme = args.theme || process.env.RELEASE_SHOTS_THEME || "light";
const only = list(args.only || process.env.RELEASE_SHOTS_ONLY);
const decor = args.decor || process.env.RELEASE_SHOTS_DECOR;
const outDir = path.resolve(
  args.out || process.env.RELEASE_SHOTS_OUT || path.join(here, "../release-notes/screenshots"),
);

if (!baseUrl || !email || !password) {
  console.error("Needs --url, --email and THINGPORT_PASSWORD (or --password). See the header of this file.");
  process.exit(1);
}
if (decor && !DECORS.includes(decor)) {
  console.error(`--decor is one of: ${DECORS.join(", ")}`);
  process.exit(1);
}

/** A shot's picture, resized and written as WebP, with the run's decoration drawn in. */
async function writeShot(input, file) {
  const resized = await sharp(input).resize({ width: MAX_WIDTH, withoutEnlargement: true }).toBuffer();
  const picture = decor ? await decorate(sharp, resized, decor, path.basename(file)) : sharp(resized);
  await picture.webp({ quality: 85 }).toFile(file);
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

/** The folder of Christmas models the Import as shot picks, made in a temporary folder: only names and sizes matter. */
function festiveFolder() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "thingport-shot-"));
  const files = {
    "Snowman/Snowman body.stl": 812000,
    "Snowman/Top hat.stl": 96000,
    "Snowman/Assembly guide.pdf": 1240000,
    "Snowman/Photo.jpg": 420000,
    "Christmas tree/Christmas tree.3mf": 2310000,
    "Christmas tree/Star topper.stl": 140000,
    "Christmas tree/README.md": 3100,
    "Snowflake ornaments/Snowflake 1.stl": 210000,
    "Snowflake ornaments/Snowflake 2.stl": 230000,
    "Snowflake ornaments/Snowflake 3.stl": 190000,
    "Snowflake ornaments/Hanging loops.pdf": 380000,
  };
  const dir = path.join(root, "Christmas decorations");
  for (const [name, size] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(size));
  }
  return { root, dir };
}

/** Studio's panels as someone might arrange them: the tree on the left, Properties on the right, Print along the bottom. */
const STUDIO_LAYOUT = {
  rails: { left: ["profiles"], right: ["properties", "parameters"], bottom: ["print"] },
  panels: {
    profiles: { mode: "docked", open: true, weight: 1 },
    properties: { mode: "docked", open: true, weight: 1 },
    print: { mode: "docked", open: true, weight: 1 },
    parameters: { mode: "floating", open: false, weight: 1 },
  },
  sizes: { left: 250, right: 280, bottom: 210 },
};

/** Administration → Storage's Free up space dialog. */
async function openFreeUpSpace(page) {
  await open(page, "/admin-storage");
  await page.getByRole("button", { name: "Free up space" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Free up space" });
  await dialog.waitFor();
  return dialog;
}

const SHOTS = [
  {
    name: "one-container",
    run: async (page) => {
      // What a two-container instance's admin sees, answered in the browser: this instance already runs as one.
      await page.route(/\/api\/settings\/version-check(\?.*)?$/, async (route) => {
        const res = await route.fetch();
        const body = await res.json();
        const sha = body.backend_sha;
        await route.fulfill({
          response: res,
          json: {
            ...body,
            setup: "split",
            latest_backend_sha: sha,
            latest_frontend_sha: sha,
            latest_app_sha: null,
            setup_notice: {
              status: "available",
              last_version: null,
              guide: "https://thingport.net/docs/guides/one-container/",
            },
          },
        });
      });
      await open(page, "/admin");
      const move = page
        .getByRole("link", { name: "How to move" })
        .or(page.getByRole("button", { name: "How to move" }));
      await move.first().waitFor({ timeout: 20000 });
      // The version the notes are for, in place of the one the instance runs before it's released.
      await page.evaluate((next) => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (/^Running Thingport /.test(node.textContent ?? "")) node.textContent = `Running Thingport ${next}`;
        }
      }, version);
      await settle(page);
      const heading = await page.getByText("Update Checker", { exact: true }).first().boundingBox();
      const notice = await move.first().boundingBox();
      // From the heading to the What's new button across from it, and down past the notice.
      const whatsNew = await page.getByRole("button", { name: "What's new" }).first().boundingBox();
      const left = heading.x - PAD;
      const top = heading.y - PAD;
      return {
        clip: {
          x: left,
          y: top,
          width: whatsNew.x + whatsNew.width + PAD - left,
          height: notice.y + notice.height + PAD * 2 - top,
        },
      };
    },
  },
  {
    name: "supporting-files",
    run: async (page) => {
      if (!model) return { skip: "no --model" };
      await stubSiteFiles(page, model);
      await open(page, `/models/${encodeURIComponent(model)}`);
      const tab = page.getByRole("tab", { name: /Supporting files/ });
      await tab.click();
      await page.getByText("Hanging loops guide.pdf").waitFor();
      await settle(page);
      return { clip: await mainClip(page) };
    },
  },
  {
    name: "missing-files",
    run: async (page) => {
      if (!model) return { skip: "no --model" };
      await stubSiteFiles(page, model, { missing: true });
      await open(page, `/models/${encodeURIComponent(model)}`);
      const tab = page.getByRole("tab", { name: /Supporting files/ });
      await tab.click();
      const band = page.getByText(/^Missing files/).first();
      await band.waitFor();
      // The page scrolls in a box of its own: the tabs go near the top, so the files under them are in view.
      await tab.evaluate((el) => {
        let box = el.parentElement;
        while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) {
          box = box.parentElement;
        }
        (box ?? document.scrollingElement).scrollTop += el.getBoundingClientRect().top - 120;
      });
      await settle(page);
      // The box with the tabs, from them down to the last file.
      const box = await cardOf(page.getByRole("tab", { name: /Supporting files/ })).boundingBox();
      const last = await page.getByText("Snowflake ornaments.step").first().boundingBox();
      return { clip: clipAround([{ ...box, height: last.y + last.height + 24 - box.y }]) };
    },
  },
  {
    name: "import-as",
    run: async (page) => {
      const { root, dir } = festiveFolder();
      try {
        // Only the plan is asked for: anything that would make a model is turned away, whatever is clicked.
        await page.route(/\/api\/(upload(\/archive.*)?|import\/zip)(\?.*)?$/, (route) =>
          route.request().method() === "POST" ? route.abort() : route.fallback(),
        );
        await open(page, "/models");
        await page.locator("input[type=file][webkitdirectory]").first().setInputFiles(dir);
        const dialog = page.getByRole("dialog", { name: /^Import Christmas decorations/ });
        await dialog
          .getByText(/\d+ models? ·/)
          .first()
          .waitFor({ timeout: 20000 });
        await settle(page, 600);
        return { clip: await clipOf(page, dialog) };
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: "studio-panels",
    run: async (page) => {
      if (!studioDesign) return { skip: "no --studio-design" };
      await page.evaluate(
        (layout) => localStorage.setItem("thingport_studio_layout", JSON.stringify(layout)),
        STUDIO_LAYOUT,
      );
      await open(page, `/studio?design=${encodeURIComponent(studioDesign)}`);
      await page.getByRole("button", { name: "Edit design" }).click({ timeout: 30000 });
      await page.locator("canvas").first().waitFor();
      // The bodies are built in a worker, and the camera eases onto them.
      await page.waitForTimeout(3000);
      // Framed again in the room the panels leave it.
      await page.getByRole("button", { name: "Home view" }).click();
      await page.waitForTimeout(1500);
      return { clip: await mainClip(page) };
    },
  },
  {
    name: "storage-browser",
    run: async (page) => {
      await open(page, "/admin-storage");
      await page.getByRole("button", { name: "Browse files" }).first().click();
      const dialog = page.getByRole("dialog").filter({ has: page.getByPlaceholder("Search all storage") });
      const search = dialog.getByPlaceholder("Search all storage");
      await search.fill("christmas");
      await dialog
        .getByText(/matched|files? ·/i)
        .first()
        .waitFor({ timeout: 20000 })
        .catch(() => undefined);
      await settle(page, 800);
      await page.evaluate(() => document.activeElement?.blur());
      return { clip: await clipOf(page, dialog) };
    },
  },
  {
    name: "free-up-space",
    run: async (page) => {
      // The dry run is only read; the clean-up itself is turned away, whatever is clicked.
      await page.route(/\/api\/admin\/storage\/cleanup(\?.*)?$/, (route) => route.abort());
      const dialog = await openFreeUpSpace(page);
      await dialog.getByRole("checkbox", { name: "Supporting files" }).click();
      // The two biggest kinds the library keeps, whatever they are: none is picked at first.
      const kinds = dialog.locator('.MuiChip-root[aria-pressed="false"]');
      await kinds
        .first()
        .waitFor({ timeout: 20000 })
        .catch(() => undefined);
      if (!(await kinds.count())) return { skip: "no supporting files to pick" };
      await kinds.first().click();
      if (await kinds.count()) await kinds.first().click();
      await dialog
        .getByText(/^Would delete/)
        .first()
        .waitFor({ timeout: 30000 });
      await settle(page, 600);
      return { clip: await clipOf(page, dialog) };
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
        await writeShot(path.join(here, "..", shot.from), file);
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
      await writeShot(png, file);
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
