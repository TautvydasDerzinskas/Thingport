import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { writeGuard } from "./modelFiles/writeGuard";
import { raiseRevisionOnUpdate } from "./modelFiles/revision";
import { STORAGE, MODEL_PREVIEWS, ADAPTED_3MFS, TAG_MOSAICS, ICONS, COVERS, AVATARS } from "./config";

// THUMBS, PREVIEWS, DESCRIPTION_IMAGES and BUNDLES are only read now, for models the storage move hasn't reached.
for (const dir of [STORAGE, MODEL_PREVIEWS, ADAPTED_3MFS, TAG_MOSAICS, ICONS, COVERS, path.join(AVATARS, "gravatar")]) {
  fs.mkdirSync(dir, { recursive: true });
}
// The cache's names before it became ADAPTED_3MFS; nothing reads them any more.
for (const old of ["sanitized-3mf", "normalized-3mf"]) {
  fs.rmSync(path.join(STORAGE, old), { recursive: true, force: true });
}

// Every client gets the write guard and the revision's rise, the one swapped in by databaseSettingsService too.
function guarded(next: PrismaClient): PrismaClient {
  next.$use(writeGuard);
  next.$use(raiseRevisionOnUpdate);
  return next;
}

let client = guarded(new PrismaClient());
let activeDatabaseUrl = process.env.DATABASE_URL;
let clientSwaps = 0;

// Forwards to whichever client is current, so databaseSettingsService.ts can swap it without
// every importer holding a stale reference.
export const prisma = new Proxy({} as PrismaClient, {
  get(_target, prop, _receiver) {
    return Reflect.get(client as object, prop, client);
  },
});

/** Only called after the new connection has been verified. */
export function setActiveClient(next: PrismaClient, databaseUrl: string): void {
  const old = client;
  client = guarded(next);
  activeDatabaseUrl = databaseUrl;
  clientSwaps += 1;
  void old.$disconnect().catch(() => undefined);
}

/** Which client is current, changed by each swap: for what's kept from the database it read (delivery's queue clock). */
export function activeClientSwaps(): number {
  return clientSwaps;
}

export function getActiveDatabaseUrl(): string {
  if (!activeDatabaseUrl) throw new Error("DATABASE_URL is not set for this instance");
  return activeDatabaseUrl;
}
