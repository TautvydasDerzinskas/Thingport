import fs from "node:fs";
import { vi } from "vitest";
import { prisma } from "../../src/db";
import { resolvePlateFilePath } from "../../src/services/printCreation";
import { relocatePrint } from "../../src/services/printService";

/** Moves a model's files as renaming it does: its folder is named again after its new name, its plates, supporting
 *  files and pictures with it. Its first plate's file before and after; throws if nothing moved. */
export async function moveModel(printId: string): Promise<{ from: string; to: string }> {
  const plate = await prisma.plate.findFirstOrThrow({ where: { printId }, orderBy: { position: "asc" } });
  const from = resolvePlateFilePath(plate);
  await prisma.print.update({ where: { id: printId }, data: { name: `moved-${printId}` } });
  await relocatePrint({ id: printId });
  const to = resolvePlateFilePath(await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } }));
  if (!from || !to || from === to || fs.existsSync(from)) throw new Error("The model's files didn't move");
  return { from, to };
}

/** Whether a request sends a file: a storage PUT, or a form with a file in it. */
function sendsAFile(input: unknown, init?: RequestInit): boolean {
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  if (method.toUpperCase() === "PUT") return true;
  return init?.body instanceof FormData && [...init.body.values()].some((value) => typeof value !== "string");
}

/** Moves the model's files (moveModel) as a publish sends the first of them, so what it reads after has moved since
 *  its run began. Wraps the site's mocked fetch, set before. */
export function moveModelOnFirstFile(printId: string): { moved: () => boolean } {
  const site = global.fetch;
  let moved = false;
  global.fetch = vi.fn<typeof fetch>(async (input, init) => {
    if (!moved && sendsAFile(input, init)) {
      moved = true;
      await moveModel(printId);
    }
    return site(input, init);
  }) as unknown as typeof fetch;
  return { moved: () => moved };
}
