import { beforeEach, describe, expect, it, vi } from "vitest";

// The switch as a page shows it: what it starts from, and how it follows a choice made in another tab.
const store: Record<string, unknown> = {};
let limit: unknown = 100;
const input = {
  checked: false,
  listeners: [] as (() => void)[],
  addEventListener: (_: string, fn: () => void) => void input.listeners.push(fn),
};
const hint = { textContent: "" };

vi.mock("../shell", () => ({
  panelQuery: (selector: string) =>
    selector === "#tg-supporting-files" ? input : selector === "#tg-supporting-files-hint" ? hint : null,
}));

vi.mock("../runtime", () => ({
  api: async () => ({ limit }),
  escapeHtml: (value: unknown) => String(value),
}));

vi.stubGlobal("chrome", {
  storage: {
    local: {
      get: async () => ({ ...store }),
      set: async (values: Record<string, unknown>) => void Object.assign(store, values),
    },
  },
});

const { instanceTakesSupportingFiles, setContext, setInstanceTakesSupportingFiles } = await import("../context");
const { loadSupportingFiles, showKeptSupportingFiles, supportingFilesKept, wireSupportingFiles } =
  await import("./supportingFiles");

function onPage(provider: "printables" | "makerworld" = "printables"): void {
  setContext({
    url: "https://example.test/model",
    instanceUrl: "http://192.168.1.20:8080",
    classification: { kind: "single", provider, externalId: "1" },
    library: null,
    canQueue: false,
    importQueue: false,
    supportingFiles: true,
  });
}

describe("the Include supporting files switch on a page", () => {
  beforeEach(() => {
    for (const key of Object.keys(store)) delete store[key];
    limit = 100;
    input.checked = false;
    input.listeners.length = 0;
    hint.textContent = "";
  });

  it("keeps a change as the last choice, ready before the import it goes with", async () => {
    onPage();
    const state = await loadSupportingFiles();
    input.checked = true;
    wireSupportingFiles(state);
    input.checked = false;
    input.listeners.forEach((listener) => listener());
    await supportingFilesKept();
    expect(store.includeSupportingFiles).toBe(false);
    expect(state?.on).toBe(false);
  });

  it("follows a choice made in another tab, as a single import from here sends that one", async () => {
    onPage("makerworld");
    const state = await loadSupportingFiles();
    input.checked = true;
    wireSupportingFiles(state);

    showKeptSupportingFiles(false);
    expect([input.checked, state?.on]).toEqual([false, false]);
    expect(hint.textContent).not.toContain("MakerWorld");

    showKeptSupportingFiles(true);
    expect([input.checked, state?.on]).toEqual([true, true]);
    expect(hint.textContent).toContain("MakerWorld");
  });

  it("stays off where the admin keeps none, whatever another tab chose", async () => {
    limit = "off";
    onPage();
    const state = await loadSupportingFiles();
    wireSupportingFiles(state);
    showKeptSupportingFiles(true);
    expect([input.checked, state]).toEqual([false, { on: false, locked: true }]);
  });

  // A guided MakerWorld collection import resolves each model's download on a page with no panel, and sends the whole
  // file list where the instance takes the switch.
  it("knows the instance takes it without a panel's context, waiting for the state that says so", async () => {
    setContext(null);
    let answer!: (takes: boolean) => void;
    setInstanceTakesSupportingFiles(new Promise<boolean>((resolve) => (answer = resolve)));
    const asked = instanceTakesSupportingFiles();
    answer(true);
    expect(await asked).toBe(true);
    setInstanceTakesSupportingFiles(false);
    expect(await instanceTakesSupportingFiles()).toBe(false);
  });

  it("doesn't let an import go with the choice before one that couldn't be kept", async () => {
    onPage();
    const state = await loadSupportingFiles();
    wireSupportingFiles(state);
    const set = vi.spyOn(chrome.storage.local, "set").mockRejectedValue(new Error("Storage is full"));
    input.checked = false;
    input.listeners.forEach((listener) => listener());
    // Tried once more as the import starts, then it says why.
    await expect(supportingFilesKept()).rejects.toThrow("Storage is full");
    expect(set).toHaveBeenCalledTimes(2);

    set.mockRestore();
    await supportingFilesKept();
    expect(store.includeSupportingFiles).toBe(false);
  });
});
