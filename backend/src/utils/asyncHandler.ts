import type { NextFunction, Request, RequestHandler, Response } from "express";
import { runAsApp } from "../modelFiles/context";

/**
 * Express 4 doesn't forward rejected promises to the error middleware, so async handlers would
 * hang. Wrap every async route handler with this.
 */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  // As the app's own work again: an upload's body parser calls on from its stream's callbacks, which lose the
  // request's context.
  return (req, res, next) => {
    Promise.resolve(runAsApp(() => fn(req, res, next))).catch(next);
  };
}
