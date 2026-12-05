import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { listStudioLibrary } from "../src/services/studioService";
import { useStorageKit } from "./harness";

// Studio's library picker (listStudioLibrary): models with a 3D file Studio imports, a page at a time.

const app = createApp();
const kit = useStorageKit(app);

describe("Studio's library picker", () => {
  it("reads on past a page of models with nothing to import, so the next importable one is reached", async () => {
    const owner = await kit.user();
    // The oldest, so it comes after a full page of the newer ones.
    const importable = await kit.model(owner, { plates: ["part.stl"] });
    for (let n = 0; n < 30; n++) await kit.model(owner, { plates: ["job.gcode"] });
    // Older than all of them however finely the clock ticks: a tie would be ordered by id.
    await prisma.print.update({
      where: { id: importable.print.id },
      data: { createdAt: new Date(Date.now() - 3_600_000) },
    });
    const page = await listStudioLibrary(owner.id, undefined, 0);
    expect(page.models.map((model) => model.id)).toEqual([importable.print.id]);
    expect(page.next_offset).toBeNull();
  }, 120_000);
});
