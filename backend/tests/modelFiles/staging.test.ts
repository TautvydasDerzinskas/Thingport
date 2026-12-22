import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BOOT_ID, disposeOtherBoots, isInternalPath, STAGING, stagingDir } from "../../src/modelFiles/staging";

// Staging (src/modelFiles/staging.ts): files on their way into a model wait on the storage disk, in a folder of their
// boot's, so they're placed by a rename and what a crash leaves goes at the next start.

const SRC = path.resolve(__dirname, "../../src");

function sources(dir = SRC): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "studio" ? [] : sources(abs);
    return entry.name.endsWith(".ts") ? [abs] : [];
  });
}

// The modules still using the system's temp folder, none of them for a file bound for storage: a file there would be
// copied into place across disks rather than renamed (Staging 1).
const TMPDIR_LEFT: Record<string, string> = {
  "services/downloadZip.ts": "a download zip built for a browser",
  "federation/remoteFiles.ts": "a partner's download zip, for a browser",
  "providers/makerworld/publish.ts": "files published out to a site",
  "providers/crealitycloud/publish.ts": "files published out to a site",
  "providers/eufymake/publish.ts": "files published out to a site",
  "providers/makeronline/publish.ts": "files published out to a site",
  "providers/nexprint/publish.ts": "files published out to a site",
  "providers/qidimaker/publish.ts": "files published out to a site",
  "providers/snapmaker/publish.ts": "files published out to a site",
  "providers/voxelshare/publish.ts": "files published out to a site",
};

describe("staging", () => {
  it("clears the folders earlier boots left at start-up, and keeps this boot's", async () => {
    const earlier = path.join(STAGING, "earlier-boot");
    fs.mkdirSync(earlier, { recursive: true });
    fs.writeFileSync(path.join(earlier, "upload-left"), "left by a crash");
    const ours = await stagingDir("kept");
    await disposeOtherBoots();
    expect(fs.existsSync(earlier)).toBe(false);
    expect(fs.existsSync(ours)).toBe(true);
    expect(path.relative(STAGING, ours).split(path.sep)[0]).toBe(BOOT_ID);
    fs.rmSync(ours, { recursive: true, force: true });
  });

  it.each([
    [".staging/boot/upload", true],
    [".migrate/run/file", true],
    [".backups/objects/ab/abcd", true],
    ["u-1/Unassigned/Model/part.stl", false],
    ["staging/part.stl", false],
  ])("says whether %s is storage's own", (relative, internal) => {
    expect(isInternalPath(relative)).toBe(internal);
  });

  it("leaves the system's temp folder only to files not bound for storage", () => {
    const users = sources()
      .filter((file) => /\btmpdir\(\)/.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.relative(SRC, file).split(path.sep).join("/"))
      .toSorted();
    expect(users).toEqual(Object.keys(TMPDIR_LEFT).toSorted());
  });
});
