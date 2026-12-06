// Print.revision rises with every change to a model, so the page can tell an older answer from a newer one. A turn's
// commit raises it in raw SQL (lane.ts raiseRevision, the journal's commit); this raises it on every other write of the
// model's row through the client, an edit, a star or a tag alike, so none has to remember to.

import type { Prisma } from "@prisma/client";

const RAISE = { increment: 1 };

/** Adds the rise to an update of a model's row that doesn't set the revision itself. */
export const raiseRevisionOnUpdate: Prisma.Middleware = async (params, next) => {
  if (params.model === "Print") {
    const args = params.args as { data?: Record<string, unknown>; update?: Record<string, unknown> } | undefined;
    if ((params.action === "update" || params.action === "updateMany") && args?.data && !("revision" in args.data)) {
      params.args = { ...args, data: { ...args.data, revision: RAISE } };
    } else if (params.action === "upsert" && args?.update && !("revision" in args.update)) {
      params.args = { ...args, update: { ...args.update, revision: RAISE } };
    }
  }
  return next(params);
};
