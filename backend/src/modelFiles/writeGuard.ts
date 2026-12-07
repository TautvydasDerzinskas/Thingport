// The runtime guard (Lane 1): a write to a model's file tables made by the app outside a turn of the model's lane, or
// Migrate's bulk import, throws under tests and is logged elsewhere. It watches the rows, not what caused them. A query
// of any kind inside the claim does the same (Staging 3).

import type { Prisma } from "@prisma/client";
import { inApp, inBulkImport, inTurn, laneContext } from "./context";

const FILE_TABLES = new Set(["Plate", "PrintFile", "PreviewImage", "DescriptionImage"]);
const WRITES = new Set(["create", "createMany", "update", "updateMany", "upsert", "delete", "deleteMany"]);
// A model's own paths, and the rows a write of it can carry along.
const PRINT_PATHS = [
  "assetsPath",
  "preparedFileId",
  "preparedFile",
  "plates",
  "files",
  "previewImages",
  "descriptionImages",
];

function writesPaths(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  return PRINT_PATHS.some((key) => key in data);
}

/** What the write changes of a model's files, or null for one that changes none. */
export function guardedWrite(params: Pick<Prisma.MiddlewareParams, "model" | "action" | "args">): string | null {
  const { model, action, args } = params;
  if (!model || !WRITES.has(action)) return null;
  if (FILE_TABLES.has(model)) return `${model}.${action}`;
  if (model !== "Print") return null;
  if (action === "delete" || action === "deleteMany") return `Print.${action}`;
  const data: unknown[] = action === "upsert" ? [args?.create, args?.update] : [args?.data];
  return data.flat().some(writesPaths) ? `Print.${action}` : null;
}

export const writeGuard: Prisma.Middleware = async (params, next) => {
  // The claim is a leaf (Staging 3): a query inside it holds every placement and move behind the database.
  if (laneContext.getStore()?.claim) {
    const message = `${params.model ?? "A query"}.${params.action} inside the claim, which holds file calls only`;
    if (process.env.VITEST) throw new Error(message);
    console.warn(`${message}:`, new Error().stack);
  }
  const what = guardedWrite(params);
  if (what && inApp() && !inTurn() && !inBulkImport()) {
    // regression/run.sh fails the run on this text in the backend's log: change both together.
    const message = `${what} outside a turn of its model's lane`;
    if (process.env.VITEST) throw new Error(message);
    console.warn(`${message}:`, new Error().stack);
  }
  return next(params);
};
