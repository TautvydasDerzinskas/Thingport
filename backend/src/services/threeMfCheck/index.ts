// Checking a 3MF before it's published to a site, and the fixed copy that's uploaded in its place (check.ts). Run in a
// worker, as it reads every mesh: the same limits as the adapter's copies.

import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { ADAPT_3MF_TIMEOUT_SECONDS, MODEL_PREVIEW_MAX_MEMORY_MB } from "../../config";
import { workerBootstrap } from "../../utils/workerBootstrap";
import { assertNoLane } from "../../modelFiles/lane";
import type { ThreeMfCheckOptions, ThreeMfCheckResult, ThreeMfRules } from "./types";
import type { ThreeMfCheckWorkerInput, ThreeMfCheckWorkerResult } from "./worker";

export type * from "./types";

const WORKER_BOOTSTRAP = workerBootstrap(__dirname, "worker");

function inWorker(input: ThreeMfCheckWorkerInput): Promise<ThreeMfCheckWorkerResult> {
  return new Promise((resolve) => {
    assertNoLane("Starting a 3MF check worker");
    const worker = new Worker(WORKER_BOOTSTRAP, {
      eval: true,
      workerData: input,
      resourceLimits: { maxOldGenerationSizeMb: MODEL_PREVIEW_MAX_MEMORY_MB },
    });
    let settled = false;
    const finish = (result: ThreeMfCheckWorkerResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      worker.terminate().then(
        () => resolve(result),
        () => resolve(result),
      );
    };
    const timeout = setTimeout(
      () => finish({ status: "error", error: `took longer than ${ADAPT_3MF_TIMEOUT_SECONDS}s` }),
      ADAPT_3MF_TIMEOUT_SECONDS * 1000,
    );
    worker.once("message", finish);
    worker.once("error", (err) => finish({ status: "error", error: err.stack ?? String(err) }));
    worker.once("exit", (code) => finish({ status: "error", error: `worker exited (code ${code}) without a result` }));
  });
}

async function run(input: ThreeMfCheckWorkerInput) {
  const outcome = await inWorker(input);
  if (outcome.status === "error") throw new Error(`3MF check failed: ${outcome.error}`);
  return outcome;
}

/** What the site would refuse of the 3MF at `srcPath`, and what Thingport would change in the copy it uploads. */
export async function checkThreeMf(
  srcPath: string,
  rules: ThreeMfRules,
  options: ThreeMfCheckOptions = {},
): Promise<ThreeMfCheckResult> {
  return (await run({ srcPath, destPath: null, rules, options })).result;
}

/** The copy to upload in the file's place written to `destPath`, where it needs one Thingport can make: `written`
 *  false when the file needs nothing, or has something only the slicer can fix (an issue with no fix). `destPath`
 *  must be new: where there's a copy to write, a file already there, the checked one included, fails the call rather
 *  than being written over. */
export async function fixThreeMf(
  srcPath: string,
  destPath: string,
  rules: ThreeMfRules,
  options: ThreeMfCheckOptions = {},
): Promise<ThreeMfCheckResult & { written: boolean }> {
  // The worker writes beside it under a name of its own, and the copy goes in place only once it's whole and only
  // where nothing is yet. A worker stopped part way (its time up) leaves just that file, which goes either way.
  // A name of its own length, whatever the copy's is: a long name plus a suffix can pass the 255 bytes a name may be.
  const staging = path.join(path.dirname(destPath), `.${randomUUID()}.3mf.part`);
  try {
    const { result, written } = await run({ srcPath, destPath: staging, rules, options });
    if (written) await publish(staging, destPath);
    return { ...result, written };
  } finally {
    // Only the worker's own file, and what it was for stands either way: a copy made, or the error that stopped it.
    await fs.rm(staging, { force: true }).catch((err: unknown) => {
      console.warn(`3MF check left ${staging} behind:`, err);
    });
  }
}

/** The whole copy at `destPath` at once, never over a file already there: linked where the disk allows it. Where it
 *  doesn't, the name is taken with an empty file, which fails where one is already, and the copy moved over it in one
 *  step; only a disk that won't do that either gets it copied over, which can be seen part way. */
async function publish(staging: string, destPath: string) {
  try {
    await fs.link(staging, destPath);
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST" || !["EPERM", "ENOTSUP", "EXDEV", "EOPNOTSUPP", "ENOSYS"].includes(code ?? "")) throw err;
  }
  const reserved = await fs.open(destPath, "wx");
  // The name is ours from here on: only our own empty file is written over, and it isn't left taken, empty or part
  // written, for a retry to find.
  try {
    await reserved.close();
    try {
      await fs.rename(staging, destPath);
    } catch {
      await fs.copyFile(staging, destPath);
    }
  } catch (err) {
    await fs.rm(destPath, { force: true }).catch(() => undefined);
    throw err;
  }
}
