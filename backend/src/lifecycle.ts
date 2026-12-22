// What a stop does (SIGTERM from `docker stop`, or SIGINT): new requests and turns are refused, a turn under way gets
// up to SHUTDOWN_GRACE_MS to finish, then the remaining connections are cut and the database let go. Without it, node as
// PID 1 ignores SIGTERM and Docker ends it with SIGKILL, cutting every save under way.

import type { Server } from "node:http";
import { prisma } from "./db";
import { closeLanes } from "./modelFiles/lane";
import { closeBackups } from "./services/backup/busy";
import { stopLinks } from "./federation/links";

const DEFAULT_GRACE_MS = 8000;

/** SHUTDOWN_GRACE_MS, or the default where it isn't a whole number of milliseconds, 0 or more: a typo mustn't turn the
 *  grace off and cut every save at once. */
export function graceFrom(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return DEFAULT_GRACE_MS;
  const ms = Number(value);
  if (Number.isFinite(ms) && ms >= 0) return Math.floor(ms);
  console.warn(`SHUTDOWN_GRACE_MS=${value} isn't a number of milliseconds; using ${DEFAULT_GRACE_MS}`);
  return DEFAULT_GRACE_MS;
}

export const SHUTDOWN_GRACE_MS = graceFrom(process.env.SHUTDOWN_GRACE_MS);

/** Stops the process gracefully; resolves once it's ready to exit. Exported for its test. */
export async function shutDown(
  server: Pick<Server, "close" | "closeIdleConnections" | "closeAllConnections">,
  graceMs = SHUTDOWN_GRACE_MS,
): Promise<void> {
  const started = Date.now();
  // Resolves once every connection has ended: requests under way, an upload or a download, get the grace too.
  const ended = new Promise<void>((resolve) => server.close(() => resolve()));
  // Keep-alive connections waiting for their next request go now; ones with a request under way finish it. A partner's
  // long poll down its link is answered at once, rather than hold the stop for its 10 s.
  server.closeIdleConnections();
  stopLinks();
  // Before the lanes: it may be holding every model, and the turns waiting for it.
  closeBackups();
  const { drained, cut } = await closeLanes(graceMs);
  if (!drained) console.warn(`Stopped before the turns of ${cut.join(", ")} finished; the next start settles them`);
  const left = Math.max(0, graceMs - (Date.now() - started));
  await Promise.race([ended, new Promise<void>((resolve) => setTimeout(resolve, left).unref())]);
  server.closeAllConnections();
  await prisma.$disconnect().catch(() => undefined);
}

/** Installs the stop handlers for the server; a second signal while stopping ends the process at once. */
export function installShutdown(server: Server): void {
  let stopping = false;
  const stop = (signal: NodeJS.Signals) => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log(`${signal}: finishing work under way, for up to ${SHUTDOWN_GRACE_MS} ms`);
    void shutDown(server).finally(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
