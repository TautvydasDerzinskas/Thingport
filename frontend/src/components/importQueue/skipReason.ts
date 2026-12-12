import type { SkipReason } from "../../api/imports";

const REASON_KEY: Record<SkipReason, string> = {
  kind: "kind",
  off: "off",
  limit: "limit",
  "same-name": "sameName",
  gallery: "gallery",
  fetch: "fetch",
};

/** The `app` key saying why a site's file wasn't kept or given back; one the page doesn't know reads as the site's. */
export const skipReasonKey = (reason: string): string =>
  `importQueue.skipped.reason.${REASON_KEY[reason as SkipReason] ?? "fetch"}`;
