import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookmarkEntry } from "../api/bookmarks";

const mounted: { value: unknown; cleanups: (() => void)[] } = { value: null, cleanups: [] };
const calls = vi.hoisted(() => ({
  list: vi.fn<() => Promise<BookmarkEntry[]>>(),
  bookmark: vi.fn<(id: string) => Promise<BookmarkEntry[]>>(),
}));
vi.mock("../api/bookmarks", () => ({ bookmarksApi: { list: calls.list } }));
vi.mock("../api/tools", () => ({ toolsApi: { bookmark: calls.bookmark } }));
vi.mock("../components/ToastProvider", () => ({ useToast: () => vi.fn<() => void>() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react", () => ({
  useState: (initial: unknown) => [mounted.value ?? initial, (value: unknown) => (mounted.value = value)],
  useEffect: (effect: () => (() => void) | void) => {
    const cleanup = effect();
    if (cleanup) mounted.cleanups.push(cleanup);
  },
  useMemo: (factory: () => unknown) => factory(),
  useRef: (initial: unknown) => ({ current: initial }),
}));

const tag: BookmarkEntry = { id: "b1", type: "tag", tag: "Benchy" };
const tool: BookmarkEntry = { id: "b2", type: "tool", tool_id: "t1", name: "Calculator", icon_url: null };

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A list request that answers when told to. */
function held() {
  let answer!: (entries: BookmarkEntry[]) => void;
  calls.list.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  return (entries: BookmarkEntry[]) => answer(entries);
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  mounted.cleanups.forEach((cleanup) => cleanup());
  mounted.cleanups = [];
  mounted.value = null;
  calls.list.mockReset();
  calls.bookmark.mockReset();
});

describe("the shared bookmarks", () => {
  it("drops an answer that comes after its account signed out", async () => {
    const answer = held();
    const store = await import("./useBookmarks");
    store.useBookmarks();
    store.resetBookmarks();
    answer([tag]);
    await settled();
    expect(mounted.value).toEqual([]);
  });

  it("keeps an order shown ahead of the server over an older answer still on its way", async () => {
    const answer = held();
    const store = await import("./useBookmarks");
    store.useBookmarks();
    store.showBookmarks([tool, tag]);
    answer([tag, tool]);
    await settled();
    expect(mounted.value).toEqual([tool, tag]);
  });

  it("loads once for whoever just reads them, and afresh for the sidebar", async () => {
    calls.list.mockResolvedValue([tag, tool]);
    const store = await import("./useBookmarks");
    store.useBookmarks();
    await store.reloadBookmarks();
    expect(mounted.value).toEqual([tag, tool]);
    const before = calls.list.mock.calls.length;
    store.useBookmarks();
    expect(calls.list).toHaveBeenCalledTimes(before);
    store.useBookmarks(1);
    expect(calls.list).toHaveBeenCalledTimes(before + 1);
  });

  it("shows the list a switch is answered with, and sends one switch per tool at a time", async () => {
    calls.list.mockResolvedValue([tag]);
    const store = await import("./useBookmarks");
    store.useBookmarks();
    await settled();
    let answer!: (entries: BookmarkEntry[]) => void;
    calls.bookmark.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const first = store.switchToolBookmark("t1", true);
    await store.switchToolBookmark("t1", true);
    expect(calls.bookmark).toHaveBeenCalledTimes(1);
    answer([tag, tool]);
    await first;
    expect(mounted.value).toEqual([tag, tool]);
    expect(calls.list).toHaveBeenCalledTimes(1);
  });
});
