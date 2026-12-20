import { authHeaders } from "../utils/auth";
import { apiBase, assertOk } from "./client";
import { FRONTEND_VERSION, type SetupNotice } from "./settings";

export type ReleaseNoteKind = "breaking" | "feature" | "improvement" | "fix";

export type ReleaseNoteItem = {
  kind: ReleaseNoteKind;
  title: string;
  description: string | null;
  scope: string | null;
  images: { url: string; caption: string | null }[];
  /** A command to copy. */
  code: string | null;
  /** Shown as a large card above the rest. */
  highlight: boolean;
  url: string | null;
};

/** An earlier release with curated notes of its own, which What's new can open in their place. */
export type EarlierRelease = { version: string; title: string | null };

/** A video of the release, shown above its notes. */
export type ReleaseVideo = {
  youtube_id: string;
  title: string | null;
  /** How long it runs, as "2:51". */
  length: string | null;
  /** A picture of the release's own to show until it plays; YouTube's thumbnail when null. */
  poster_url: string | null;
};

export type ReleaseNotes = {
  version: string;
  /** "curated" from release-notes/latest-release-notes.json, "changelog" from CHANGELOG.md, "none" when unreachable. */
  source: "curated" | "changelog" | "none";
  title: string | null;
  summary: string | null;
  items: ReleaseNoteItem[];
  /** GitHub usernames of the people who helped with the release. Missing from a backend older than 1.7.0. */
  contributors?: string[];
  /** Missing from a backend older than 1.9.0. */
  video?: ReleaseVideo | null;
  releases_url: string;
  /** Newest first. Missing from a backend older than the archive's menu. */
  earlier?: EarlierRelease[];
  /** A seasonal decoration for the notes' header. Missing from a backend before 1.10.0. */
  decor?: "winter" | null;
  /** For admins of a two-container instance: shown as a band under the title. Missing from a backend before 1.10.0. */
  setup_notice?: SetupNotice | null;
};

export const releaseNotesApi = {
  /** The backend's own version without `version`; `since` widens the notes to every release after it. */
  get: async (options: { version?: string | null; since?: string | null } = {}): Promise<ReleaseNotes> => {
    const params = new URLSearchParams();
    if (options.version) params.set("version", options.version);
    if (options.since) params.set("since", options.since);
    if (FRONTEND_VERSION) params.set("frontend", FRONTEND_VERSION);
    const res = await fetch(`${apiBase()}/release-notes?${params}`, { headers: authHeaders() });
    assertOk(res, "Failed to load what's new");
    return res.json();
  },
};
