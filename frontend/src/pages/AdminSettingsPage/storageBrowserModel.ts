import type { Theme } from "@mui/material/styles";
import {
  STORAGE_GROUPS,
  type GroupBytes,
  type StorageFile,
  type StorageFolder,
  type StorageGroup,
  type SupportingFilter,
} from "../../api/admin";

// What the storage browser decides apart from how it draws: the colours of each group, the order rows go in, what a
// search asks, and which actions a file offers.

export type SortBy = "name" | "size";

/** What the browser searches for; nothing set lists the folder instead. */
export type BrowserQuery = {
  text: string;
  groups: StorageGroup[];
  missing: boolean;
  /** Free up space's "Show these files": what its clean-up of supporting files would delete. */
  supporting: SupportingFilter | null;
};

export const NO_QUERY: BrowserQuery = { text: "", groups: [], missing: false, supporting: null };

export const isSearching = (query: BrowserQuery) =>
  query.text.trim() !== "" || query.groups.length > 0 || query.missing || query.supporting !== null;

/** As the Storage card's bar draws them: supporting files striped in the model files' colour, prepared prints in the
 *  slicer copies'. */
export function groupStyles(theme: Theme): Record<StorageGroup, { color: string; hatched: boolean }> {
  const { series } = theme.thingport.chart;
  return {
    model: { color: series[0], hatched: false },
    supporting: { color: series[0], hatched: true },
    prepared: { color: series[5], hatched: true },
    pictures: { color: series[2], hatched: false },
    previews: { color: series[1], hatched: false },
    slicer: { color: series[5], hatched: false },
  };
}

export const groupParts = (kinds: GroupBytes, styles: ReturnType<typeof groupStyles>) =>
  STORAGE_GROUPS.map((group) => ({ key: group, value: kinds[group], ...styles[group] }));

/** The groups that hold the most of `kinds`, biggest first, `count` at most and none of zero. */
export const topGroups = (kinds: GroupBytes, count = 2): [StorageGroup, number][] =>
  STORAGE_GROUPS.map((group): [StorageGroup, number] => [group, kinds[group]])
    .filter(([, bytes]) => bytes > 0)
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, count);

const compareNames = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

export const sortFolders = (folders: StorageFolder[], by: SortBy) =>
  folders.toSorted((a, b) =>
    by === "size" && b.bytes !== a.bytes ? b.bytes - a.bytes : compareNames(a.label ?? a.name, b.label ?? b.name),
  );

export const sortFiles = (files: StorageFile[], by: SortBy) =>
  files.toSorted((a, b) => (by === "size" && b.size !== a.size ? b.size - a.size : compareNames(a.name, b.name)));

/** "", then each folder down to `path`: the tree's nodes open on the way to it. */
export const ancestorsOf = (path: string): string[] => {
  const parts = path ? path.split("/") : [];
  return ["", ...parts.map((_, index) => parts.slice(0, index + 1).join("/"))];
};

export type FileAction = "open" | "show" | "download" | "restore" | "forget" | "delete";

/** What a file's menu offers. A model opens only for its owner; only a supporting file can be restored, forgotten or
 *  deleted, never a model file, the prepared print or a picture; a missing one can't be downloaded or deleted, and one
 *  that's there can't be forgotten or restored. */
export function actionsFor(file: StorageFile, { me, inResults }: { me: string | undefined; inResults: boolean }) {
  const actions: FileAction[] = [];
  if (file.owner_id === me) actions.push("open");
  if (inResults) actions.push("show");
  const there = file.location === "managed" || file.location === "source";
  if (there) actions.push("download");
  if (file.kind === "file" && file.location === "missing") {
    if (file.origin === "import" && file.site) actions.push("restore");
    actions.push("forget");
  }
  if (file.kind === "file" && file.location === "managed") actions.push("delete");
  return actions;
}
