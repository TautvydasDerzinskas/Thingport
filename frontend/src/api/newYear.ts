import { authHeaders } from "../utils/auth";
import { timeZone } from "./activity";
import { apiBase, assertOkWithMessage, UnauthorizedError } from "./client";
import type { DashboardModel } from "./dashboard";

export type TopDownload = Pick<DashboardModel, "id" | "name" | "thumb_url" | "photo_url" | "render_url"> & {
  downloads: number;
};

/** What the user did in the year before `year` (backend services/newYearService.ts). */
export type NewYearSummary = {
  year: number;
  imported: number;
  uploaded: number;
  /** Made with a tool or in Studio. */
  created: number;
  top_download: TopDownload | null;
  /** They have the year's badge, and achievements are on. */
  badge: boolean;
};

export const newYearApi = {
  /** What to greet the user with, or null when it isn't time or they have been this year. Asking is what greets them:
   *  only the first ask of a year is answered. */
  claim: async (): Promise<NewYearSummary | null> => {
    const res = await fetch(`${apiBase()}/me/new-year`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ tz: timeZone() }),
    });
    if (res.status === 401) throw new UnauthorizedError();
    await assertOkWithMessage(res, "Failed to load the New Year greeting");
    return ((await res.json()) as { greeting: NewYearSummary | null }).greeting;
  },

  /** A year's greeting again. */
  get: async (year: number): Promise<NewYearSummary> => {
    const res = await fetch(`${apiBase()}/me/new-year/${year}?${new URLSearchParams({ tz: timeZone() })}`, {
      headers: authHeaders(),
    });
    if (res.status === 401) throw new UnauthorizedError();
    await assertOkWithMessage(res, "Failed to load the New Year greeting");
    return res.json();
  },
};
