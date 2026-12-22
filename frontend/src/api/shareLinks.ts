import { authHeaders } from "../utils/auth";
import { apiBase, assertOkWithMessage, readErrorMessage } from "./client";
import type { License, Plate, PreviewImage } from "./prints";

/** A link that opens one of the user's models to anyone who has it. */
export type ShareLink = {
  id: string;
  /** From this instance's root when it has no public address set: shareLinkAddress completes it. */
  url: string;
  allow_download: boolean;
  /** Null never expires. */
  expires_at: string | null;
  expired: boolean;
  opens: number;
  last_opened_at: string | null;
  created_at: string;
  model: { id: string; title: string; thumb_url: string | null; sharing_forbidden: boolean };
  /** Only on an admin's list of everyone's. */
  owner?: { id: string; display_name: string; avatar_url: string };
};

export type ShareLinkDays = 7 | 30 | null;
export type ShareLinkPatch = { allow_download?: boolean; expires_in_days?: ShareLinkDays };
export type ShareLinkSettings = { enabled: boolean };

/** What a link's page shows. */
export type SharedModel = {
  allow_download: boolean;
  shared_by: { id: string; display_name: string; avatar_url: string };
  model: {
    title: string;
    notes: string | null;
    creator: string | null;
    source_url: string | null;
    source_provider: string | null;
    tags: string[];
    license: License | null;
    preview_images: PreviewImage[];
    render_url: string | null;
    plates: Plate[];
    files: { id: string; filename: string; folder: string | null; size: number; url: string }[];
    total_size: number;
  };
};

/** The link is expired, deleted, switched off or never was: the server doesn't say which. */
export class ShareLinkGoneError extends Error {
  constructor() {
    super("This link doesn't work any more");
    this.name = "ShareLinkGoneError";
  }
}

/** The whole address to pass on: the instance's public one, else the one this browser uses. */
export const shareLinkAddress = (link: Pick<ShareLink, "url">) => new URL(link.url, window.location.origin).toString();

async function send<T>(path: string, fallback: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(
    `${apiBase()}${path}`,
    body === undefined
      ? { method, headers: authHeaders() }
      : { method, headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(body) },
  );
  await assertOkWithMessage(res, fallback);
  return res.json();
}

export const shareLinksApi = {
  list: () => send<ShareLink[]>("/share-links", "Failed to load share links"),
  listAll: () => send<ShareLink[]>("/share-links/all", "Failed to load share links"),
  /** The model's link, made when it has none. */
  ensure: (printId: string) =>
    send<{ link: ShareLink; created: boolean }>(
      `/print/${encodeURIComponent(printId)}/share-link`,
      "Failed to make the link",
      "PUT",
      {},
    ),
  update: (id: string, patch: ShareLinkPatch) =>
    send<ShareLink>(`/share-links/${encodeURIComponent(id)}`, "Failed to save the link", "PATCH", patch),
  remove: (id: string) =>
    send<{ ok: true }>(`/share-links/${encodeURIComponent(id)}`, "Failed to delete the link", "DELETE"),
  getSettings: () => send<ShareLinkSettings>("/share-links/settings", "Failed to load the share links setting"),
  updateSettings: (settings: ShareLinkSettings) =>
    send<ShareLinkSettings>("/share-links/settings", "Failed to save the share links setting", "PATCH", settings),
};

/** What a link opens, read without the session: everyone gets the same page. `again` for one this browser has opened
 *  before, which isn't counted. */
export async function openSharedModel(token: string, again: boolean): Promise<SharedModel> {
  const res = await fetch(`${apiBase()}/s/${encodeURIComponent(token)}${again ? "?again=1" : ""}`);
  if (res.status === 404) throw new ShareLinkGoneError();
  if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to load the page"));
  return res.json();
}

export const sharedZipUrl = (token: string) => `${apiBase()}/s/${encodeURIComponent(token)}/download.zip`;
