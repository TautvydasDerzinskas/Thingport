import type { NextFunction, Request, Response } from "express";

// Closed while a restore puts another database and other files in place: nothing may read or write either meanwhile. On
// its own, so app.ts can ask without loading the restore.

export type RestoreStep = "safety" | "checking" | "files" | "database" | "placing" | "restarting";
export type RestoreProgress = { step: RestoreStep; bytes: number; total_bytes: number };

let progress: RestoreProgress | null = null;
let closed = false;

export const restoreProgress = (): RestoreProgress | null => progress;
export function setRestoreProgress(next: RestoreProgress | null): void {
  progress = next;
}

export function closeGate(): () => void {
  closed = true;
  return () => {
    closed = false;
  };
}

/** Answers every request with 503 while the gate is closed. The step goes with it, for the Backups page to show, as
 *  nobody can be told apart by then: it says nothing of the library. */
export function restoreGate(_req: Request, res: Response, next: NextFunction): void {
  if (!closed) return next();
  res
    .status(503)
    .set("Retry-After", "10")
    .json({ detail: "Thingport is restoring a backup; try again in a moment", code: "restoring", restoring: progress });
}

/** Tests only: serves again after a restore, as a new process would. */
export function reopenGateForTest(): void {
  if (!process.env.VITEST) throw new Error("Reopening the gate is a test seam");
  closed = false;
  progress = null;
}
