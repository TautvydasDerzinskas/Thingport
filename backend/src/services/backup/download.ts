import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import type { Response } from "express";
import { isMissingError } from "../../modelFiles/storageFs";
import { HttpError } from "../../utils/fileUtils";
import { TAR_END, type TarFile, tarHeader, tarPadding, tarSize } from "../../utils/tarWriter";
import { holdBackup, openStore } from "./runs";

// A backup as one file: a plain tar any computer opens, with the database's dump, the storage folder as it was, and the
// manifest saying each file's SHA-256. Written straight to the browser, so it takes no room on the server.

type Part = TarFile & { source: string | Buffer };

/** Sends the backup, or throws before anything is sent when a file of it is missing. Resolves once it's sent or the
 *  browser has gone. */
export async function sendBackup(res: Response, id: string): Promise<void> {
  const release = holdBackup(id);
  try {
    const store = await openStore();
    const manifest = await store.manifest(id);
    if (!manifest) throw new HttpError(404, "No such backup");
    const folder = `thingport-backup-${id}`;
    const made = new Date(manifest.info.createdAt);
    const listing = Buffer.from(JSON.stringify(manifest));
    const parts: Part[] = [
      { name: `${folder}/manifest.json`, size: listing.length, mtime: made, mode: 0o600, source: listing },
      {
        name: `${folder}/database.dump`,
        size: manifest.database.size,
        mtime: made,
        mode: 0o600,
        source: store.dumpPath(id),
      },
      // There even when it's empty, as the steps for restoring by hand copy it.
      { name: `${folder}/storage/`, size: 0, mtime: made, mode: 0o755, source: Buffer.alloc(0) },
      ...manifest.files.map((file) => ({
        name: `${folder}/storage/${file.path}`,
        size: file.size,
        mtime: new Date(Number(BigInt(file.mtimeNs) / 1_000_000n)),
        source: store.objectPath(file.sha256),
      })),
    ];
    for (const { source, size } of parts) {
      if (typeof source !== "string") continue;
      const found = await fs.stat(source).catch((err: unknown) => {
        if (isMissingError(err)) return null;
        throw err;
      });
      if (found?.size !== size) throw new HttpError(409, "Files of this backup are missing or damaged.", "damaged");
    }

    res.status(200).set({
      "Content-Type": "application/x-tar",
      "Content-Length": String(tarSize(parts)),
      "Content-Disposition": `attachment; filename="${folder}.tar"`,
      "Cache-Control": "no-store",
    });
    const write = async (chunk: Buffer) => {
      if (res.destroyed) throw new ClientGone();
      if (res.write(chunk)) return;
      await new Promise<void>((resolve) => {
        const go = () => {
          res.off("drain", go).off("close", go);
          resolve();
        };
        res.once("drain", go).once("close", go);
      });
    };
    try {
      for (const part of parts) {
        await write(tarHeader(part));
        if (typeof part.source === "string") {
          let sent = 0;
          for await (const chunk of createReadStream(part.source, {
            highWaterMark: 1 << 20,
          }) as AsyncIterable<Buffer>) {
            sent += chunk.length;
            if (sent > part.size) break;
            await write(chunk);
          }
          if (sent !== part.size) throw new Error(`${part.source} changed while it was sent`);
        } else await write(part.source);
        await write(Buffer.alloc(tarPadding(part.size)));
      }
      res.end(TAR_END);
    } catch (err) {
      if (err instanceof ClientGone) return;
      // Past the headers, only a cut connection tells the browser the file isn't whole.
      res.destroy(err instanceof Error ? err : new Error(String(err)));
    }
  } finally {
    release();
  }
}

class ClientGone extends Error {}
