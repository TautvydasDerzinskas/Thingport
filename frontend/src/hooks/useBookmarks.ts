import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { bookmarksApi, type BookmarkEntry } from "../api/bookmarks";
import { UnauthorizedError } from "../api/client";
import { toolsApi } from "../api/tools";
import { useToast } from "../components/ToastProvider";

// The sidebar's bookmarks, shared by every user of the hook as useTools is: a tool bookmarked from its window or the
// Tools page shows in the sidebar at once.

let cached: BookmarkEntry[] | undefined;
let inFlight: Promise<void> | null = null;
// Bumped on sign-in and sign-out, so an answer still on its way for the previous account is dropped.
let account = 0;
// A newer load, or an order shown ahead of the server, supersedes an older answer.
let generation = 0;
const listeners = new Set<(entries: BookmarkEntry[]) => void>();

function publish(entries: BookmarkEntry[]) {
  cached = entries;
  listeners.forEach((listener) => listener(entries));
}

/** Loads them again. A failure leaves the list as it was: it's a navigation aid, not worth an error. */
export function reloadBookmarks(): Promise<void> {
  const forAccount = account;
  const forGeneration = ++generation;
  const request: Promise<void> = bookmarksApi
    .list()
    .then(
      (entries) => {
        if (forAccount === account && forGeneration === generation) publish(entries);
      },
      () => undefined,
    )
    .finally(() => {
      if (inFlight === request) inFlight = null;
    });
  inFlight = request;
  return request;
}

/** Shows an order at once, ahead of the server saving it. */
export function showBookmarks(entries: BookmarkEntry[]) {
  generation++;
  publish(entries);
}

// The tools whose bookmark is being switched, and to what: every switch shows it at once, the Tools page's menu and
// the tool's window alike, and a second switch for the same tool isn't sent while the first is on its way.
let switching: Readonly<Record<string, boolean>> = {};
const switchingListeners = new Set<(value: Readonly<Record<string, boolean>>) => void>();
// Switches are sent one at a time, so each answer has every earlier switch in it and they come back in saved order.
let switchQueue: Promise<void> = Promise.resolve();

function setSwitching(next: Readonly<Record<string, boolean>>) {
  switching = next;
  switchingListeners.forEach((listener) => listener(next));
}

/** Forgets the previous account's bookmarks; call on sign-in and sign-out. */
export function resetBookmarks() {
  account++;
  generation++;
  cached = undefined;
  inFlight = null;
  switchQueue = Promise.resolve();
  setSwitching({});
  // Whoever signs in next loads their own: the sidebar does as it mounts.
  listeners.forEach((listener) => listener([]));
}

/** The bookmarks shown, with one tool's as the server's answer has it. The rest of that answer can be older than
 *  what's shown, when they were dragged into a new order meanwhile, so only that tool's row is taken. */
function withToolFrom(answer: BookmarkEntry[], toolId: string): BookmarkEntry[] {
  if (!cached) return answer;
  const isTool = (entry: BookmarkEntry) => entry.type === "tool" && entry.tool_id === toolId;
  const saved = answer.find(isTool);
  if (!saved) return cached.filter((entry) => !isTool(entry));
  // A new bookmark goes after the others, as the server orders it.
  return cached.some(isTool) ? cached.map((entry) => (isTool(entry) ? saved : entry)) : [...cached, saved];
}

/** Bookmarks a tool or takes its bookmark away, and shows the change as the server saved it, with no second request
 *  that could fail. Does nothing while that tool's switch is already on its way. */
export function switchToolBookmark(toolId: string, on: boolean): Promise<void> {
  if (toolId in switching) return Promise.resolve();
  const forAccount = account;
  setSwitching({ ...switching, [toolId]: on });
  const run = switchQueue.then(async () => {
    // Signed out while it waited: it isn't sent as whoever signed in since.
    if (forAccount !== account) return;
    try {
      const entries = await (on ? toolsApi.bookmark(toolId) : toolsApi.unbookmark(toolId));
      if (forAccount === account) {
        // Showing it drops a load still on its way, such as the one a failed drag starts to put the saved order
        // back, so that one is made again, now after this switch is saved.
        const loading = inFlight !== null;
        showBookmarks(withToolFrom(entries, toolId));
        if (loading) void reloadBookmarks();
      }
    } finally {
      if (forAccount === account) {
        const { [toolId]: _done, ...rest } = switching;
        setSwitching(rest);
      }
    }
  });
  switchQueue = run.catch(() => undefined);
  return run;
}

/** The user's bookmarks in their order, empty until they've loaded. Given `refresh`, they're loaded afresh on mount
 *  and whenever it changes; without, only if nothing has loaded them yet. */
export function useBookmarks(refresh?: number): BookmarkEntry[] {
  const [entries, setEntries] = useState<BookmarkEntry[]>(cached ?? []);
  useEffect(() => {
    listeners.add(setEntries);
    setEntries(cached ?? []);
    return () => {
      listeners.delete(setEntries);
    };
  }, []);
  useEffect(() => {
    if (refresh !== undefined || (!cached && !inFlight)) void reloadBookmarks();
  }, [refresh]);
  return entries;
}

/** Which tools are bookmarked, and a switch for each that shows the change at once. */
export function useToolBookmarks(onUnauthorized?: () => void) {
  const { t } = useTranslation("app");
  const toast = useToast();
  const entries = useBookmarks();
  const stored = useMemo(
    () => new Set(entries.flatMap((entry) => (entry.type === "tool" ? [entry.tool_id] : []))),
    [entries],
  );
  const [pending, setPending] = useState(switching);
  useEffect(() => {
    switchingListeners.add(setPending);
    setPending(switching);
    return () => {
      switchingListeners.delete(setPending);
    };
  }, []);

  const isBookmarked = (toolId: string) => pending[toolId] ?? stored.has(toolId);

  const toggle = async (toolId: string) => {
    try {
      await switchToolBookmark(toolId, !isBookmarked(toolId));
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else toast({ message: t("tools.bookmark.failed"), severity: "error" });
    }
  };

  return { isBookmarked, toggle };
}
