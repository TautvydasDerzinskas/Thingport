import { beforeEach, describe, expect, it, vi } from "vitest";

const apiCall = vi.hoisted(() => vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>());
const supportingFilesField = vi.hoisted(() => vi.fn<() => Promise<{ include_supporting_files?: boolean }>>());
const executeScript = vi.hoisted(() => vi.fn<(options: { args: unknown[] }) => Promise<{ result: unknown }[]>>());
vi.mock("../../background/api", () => ({ apiCall, supportingFilesField }));
vi.mock("../../background/importJobs", () => ({ importSingle: vi.fn() }));
vi.mock("../../background/recentImports", () => ({ recordRecentImport: vi.fn() }));
vi.mock("../../background/localize", () => ({ backgroundText: async (key: string) => key }));
vi.stubGlobal("chrome", { scripting: { executeScript }, cookies: { get: vi.fn() } });

const { resolveMakeronlineFiles, runWaitingImports } = await import("./background");

const MODEL_URL = "https://www.makeronline.com/en/model/281521";
const request = (name: string, profileId: string | null, extra = false) => ({
  payload: { key: name },
  name,
  profile_id: profileId,
  ...(extra ? { extra: true } : {}),
});
const PLAN = [request("scraper.3mf", "176077"), request("guide.pdf", null, true), request("photo.png", null, true)];
const PUZZLE = { code: 1003, message: "Please verify", data: { captchaLevel: 1 } };

/** The page's download call as signInPage makes it: each file signed, but those `refused`, where it stops. */
function page(refused: Record<string, unknown> = {}) {
  executeScript.mockImplementation(async ({ args }) => {
    const answers = [];
    for (const { name } of args[0] as { name: string }[]) {
      const answer = refused[name] ?? { code: 0, message: "ok", data: `https://www.makeronline.com/signed/${name}` };
      answers.push(answer);
      if (answer !== undefined && (answer as { code: number }).code !== 0) break;
    }
    return [{ result: answers }];
  });
}

/** The plan answered with `requests`, and what each call to the instance sent. */
function instance(requests: unknown[], waiting: unknown[] = []) {
  apiCall.mockImplementation(async (method, path) => {
    if (path.endsWith("/plan")) return { title: "Scraper", requests };
    if (method === "GET" && path.endsWith("/waiting")) return waiting;
    if (path.includes("/waiting/")) return { id: "print-1", import_outcome: "imported" };
    return {};
  });
  const sent = (suffix: string) =>
    apiCall.mock.calls.filter(([, path]) => path.endsWith(suffix)).map(([, , body]) => body);
  return sent;
}

describe("MakerOnline's extras, signed by Grab", () => {
  beforeEach(() => {
    apiCall.mockReset();
    executeScript.mockReset();
    supportingFilesField.mockReset().mockResolvedValue({ include_supporting_files: true });
  });

  it("signs them after the rest, within the time limits and with no puzzle, up to the first it can't get", async () => {
    const sent = instance(PLAN);
    page({ "photo.png": PUZZLE });

    const files = await resolveMakeronlineFiles(7, MODEL_URL, "url", { puzzles: true, include: true });

    expect(sent("/plan")).toEqual([{ url: MODEL_URL, scope: "url", include_supporting_files: true }]);
    expect(files).toEqual([
      { url: "https://www.makeronline.com/signed/scraper.3mf", name: "scraper.3mf", profile_id: "176077" },
      { url: "https://www.makeronline.com/signed/guide.pdf", name: "guide.pdf", profile_id: null, extra: true },
    ]);
    const [own, extras] = executeScript.mock.calls.map(([options]) => options.args);
    expect((own[0] as { name: string }[]).map((each) => each.name)).toEqual(["scraper.3mf"]);
    // The model's own may show the site's puzzle; its extras never do, and stop at the time limits.
    expect(own[4]).toBeGreaterThan(0);
    expect((extras[0] as { name: string }[]).map((each) => each.name)).toEqual(["guide.pdf", "photo.png"]);
    expect(extras[4]).toBe(0);
    expect(extras[6]).toEqual({ askMs: 15_000, untilMs: expect.any(Number) });
  });

  it("goes on without them where the page can't be asked", async () => {
    instance(PLAN);
    page();
    executeScript.mockImplementationOnce(async ({ args }) => [
      { result: (args[0] as unknown[]).map(() => ({ code: 0, message: "ok", data: "https://www.makeronline.com/s" })) },
    ]);
    executeScript.mockRejectedValueOnce(new Error("The tab was closed"));

    const files = await resolveMakeronlineFiles(7, MODEL_URL, "url", { include: true });

    expect(files.map((file) => file.name)).toEqual(["scraper.3mf"]);
  });

  it("asks an instance without the switch for the plan an older Grab asks for", async () => {
    const sent = instance([request("scraper.3mf", "176077")]);
    page();

    await resolveMakeronlineFiles(7, MODEL_URL, "url");

    expect(sent("/plan")).toEqual([{ url: MODEL_URL, scope: "url" }]);
    expect(executeScript).toHaveBeenCalledTimes(1);
  });

  it("brings a waiting import by the switch it was queued with, sending Grab's own for one queued without", async () => {
    const sent = instance(PLAN, [
      { id: "w1", url: MODEL_URL, scope: "url", collection_id: null, include_supporting_files: false },
      { id: "w2", url: MODEL_URL, scope: "url", collection_id: null, include_supporting_files: null },
    ]);
    page();

    await runWaitingImports(7);

    expect(
      sent("/plan").map((body) => (body as { include_supporting_files?: boolean }).include_supporting_files),
    ).toEqual([false, true]);
    expect(
      sent("?async=1").map((body) => (body as { include_supporting_files?: boolean }).include_supporting_files),
    ).toEqual([true, true]);
  });
});
