import type { Request, Response } from "express";
import { HttpError } from "../utils/fileUtils";

// What share links may send out, so one passed around can't take all of a home server's upload. Kept in memory: a
// restart forgetting the counts costs nothing.

const WINDOW_MS = 10 * 60 * 1000;
/** Files started in a window, and sent at once: for one link, and for one visitor over every link. */
export const LINK_LIMITS = { started: 300, atOnce: 6 };
export const VISITOR_LIMITS = { started: 100, atOnce: 3 };
/** Zips are written to disk before they're sent, so they're scarcer still: this many at once, over every link. */
export const ZIPS_AT_ONCE = 2;

type Use = { since: number; started: number; sending: number };
const uses = new Map<string, Use>();
let zips = 0;

/** Who's asking. Behind a proxy that's the first address it forwarded, which a visitor can make up: that only gets them
 *  past their own limit, and the link's still holds. */
function visitorOf(req: Request): string {
  const forwarded = req.header("x-forwarded-for")?.split(",")[0].trim();
  return (forwarded || req.header("x-real-ip") || req.socket.remoteAddress || "unknown").slice(0, 64);
}

function useOf(key: string, now: number): Use {
  const use = uses.get(key);
  if (use && now - use.since < WINDOW_MS) return use;
  const fresh = { since: now, started: 0, sending: use?.sending ?? 0 };
  uses.set(key, fresh);
  return fresh;
}

function forgetOld(now: number): void {
  if (uses.size < 1000) return;
  for (const [key, use] of uses) if (!use.sending && now - use.since >= WINDOW_MS) uses.delete(key);
}

/** Takes a place for the file about to be sent, given back when the answer ends. Throws a 429 when there's none. A
 *  preview isn't counted as started: one still being made is asked for every few seconds until it's there. */
export function takePlace(
  req: Request,
  res: Response,
  linkId: string,
  kind: "file" | "zip" | "preview" = "file",
): void {
  const now = Date.now();
  forgetOld(now);
  const link = useOf(`link:${linkId}`, now);
  const visitor = useOf(`visitor:${visitorOf(req)}`, now);
  const over = (use: Use, limits: typeof LINK_LIMITS) =>
    (kind !== "preview" && use.started >= limits.started) || use.sending >= limits.atOnce;
  if (over(link, LINK_LIMITS) || over(visitor, VISITOR_LIMITS) || (kind === "zip" && zips >= ZIPS_AT_ONCE)) {
    res.setHeader("Retry-After", "60");
    throw new HttpError(429, "Too many downloads at once. Try again in a minute.", "share_link_busy");
  }
  for (const use of [link, visitor]) {
    if (kind !== "preview") use.started += 1;
    use.sending += 1;
  }
  if (kind === "zip") zips += 1;
  res.once("close", () => {
    // A window that ended meanwhile was replaced by one holding this count: that one is told.
    for (const key of [`link:${linkId}`, `visitor:${visitorOf(req)}`]) {
      const use = uses.get(key);
      if (use) use.sending = Math.max(0, use.sending - 1);
    }
    if (kind === "zip") zips -= 1;
  });
}

/** For tests. */
export function forgetShareLinkUse(): void {
  uses.clear();
  zips = 0;
}
