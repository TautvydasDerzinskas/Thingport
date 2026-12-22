import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import { syncEntry } from "../../modelFiles/storageFs";
import { liveDatabaseEnv } from "../migrate/postgres";
import { RESTORE_SCHEMA } from "./database";
import { BackupError } from "./errors";

const TAIL = 20;
const ROOM_CHECK_MS = 250;

/** Dumps the database to a new file, in pg_dump's custom format, which pg_restore reads. Its size isn't known before,
 *  so `hasRoom` is asked as it's written, and it's stopped when there isn't. */
export async function dumpDatabase(
  file: string,
  signal: AbortSignal,
  hasRoom: () => Promise<boolean>,
): Promise<{ size: number; sha256: string }> {
  const env = liveDatabaseEnv("thingport-backup");
  if (!env) throw new BackupError("no_database", "This instance's database connection isn't set.");
  // Made first, so it's never readable by anyone else: it holds password hashes and sign-ins.
  await fs.writeFile(file, "", { flag: "wx", mode: 0o600 });
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.env.PG_DUMP_PATH || "pg_dump",
      ["-Fc", "--no-password", `--exclude-schema=${RESTORE_SCHEMA}`, "--file", file],
      {
        env,
        signal,
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    let full = false;
    const watch = setInterval(() => {
      void hasRoom().then((room) => {
        if (room || full) return;
        full = true;
        child.kill();
      });
    }, ROOM_CHECK_MS);
    const said: string[] = [];
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      said.push(text);
      if (said.length > TAIL) said.shift();
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      clearInterval(watch);
      reject(err.code === "ENOENT" ? new BackupError("no_dump_tool", "pg_dump isn't installed on this server.") : err);
    });
    child.on("close", (code) => {
      clearInterval(watch);
      if (full) reject(new BackupError("no_space", "The disk ran out of room while the database was dumped."));
      else if (code === 0) resolve();
      else {
        const words = said.join("").trim().split("\n").slice(-6).join("\n");
        reject(new BackupError("dump_failed", words || `pg_dump exited with ${code}`));
      }
    });
  });
  await syncEntry(file);
  const hash = crypto.createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) {
    signal.throwIfAborted();
    hash.update(chunk);
    size += chunk.length;
  }
  return { size, sha256: hash.digest("hex") };
}
