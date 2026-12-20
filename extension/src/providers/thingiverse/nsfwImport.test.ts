import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThingAnswer } from "./thingInPage";

// A Thing marked NSFW, which the instance isn't shown: it answers the import with its code, and Grab reads the Thing
// in the user's thingiverse.com tab and imports it again with that. Answered over fetch, as apiCall is for real.
type Answer = { status?: number; body: unknown };

const INSTANCE = "http://192.168.1.20:8080";
const THING_URL = "https://www.thingiverse.com/thing:3054643";
const THING = { id: 3054643, name: "Pipe Clamp", zip_data: { files: [], images: [] } };
const NSFW_TASK = {
  status: "error",
  detail: "This Thing is marked NSFW on Thingiverse...",
  http_status: 403,
  code: "thingiverse_nsfw",
};

let answers: Record<string, Answer[]>;
const requests: { route: string; body: unknown }[] = [];
const store: Record<string, unknown> = {};
let tab: ThingAnswer | Error;
const scripted: { target: { tabId: number }; world: string; args: unknown[] }[] = [];

vi.mock("../../background/recentImports", () => ({ recordRecentImport: async () => undefined }));

vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
  const route = `${init.method ?? "GET"} ${url.replace(`${INSTANCE}/api`, "")}`;
  requests.push({ route, body: init.body ? JSON.parse(init.body as string) : undefined });
  const queued = answers[route];
  if (!queued?.length) return new Response(JSON.stringify({ detail: "Not found" }), { status: 404 });
  const { status = 200, body } = queued.length > 1 ? queued.shift()! : queued[0];
  return new Response(JSON.stringify(body), { status });
});

vi.stubGlobal("chrome", {
  action: { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined },
  cookies: { get: async () => null },
  storage: {
    local: {
      get: async () => ({ ...store }),
      set: async (values: Record<string, unknown>) => void Object.assign(store, values),
    },
  },
  scripting: {
    executeScript: async (call: { target: { tabId: number }; world: string; args: unknown[] }) => {
      scripted.push(call);
      if (tab instanceof Error) throw tab;
      return [{ result: tab }];
    },
  },
});

const { importThingiverseThing } = await import("./background");

/** Runs the 1s waits between polls without waiting for them. */
async function settle<T>(work: Promise<T>): Promise<T> {
  const state = { pending: true };
  const done = () => {
    state.pending = false;
  };
  work.then(done, done);
  while (state.pending) await vi.advanceTimersByTimeAsync(1000);
  return work;
}

const imports = () => requests.filter((request) => request.route === "POST /import?async=1");
const importThing = () => settle(importThingiverseThing(7, { url: THING_URL, collectionId: null, title: null }));

describe("an NSFW Thingiverse Thing, imported with Grab", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    requests.length = 0;
    scripted.length = 0;
    for (const key of Object.keys(store)) delete store[key];
    Object.assign(store, {
      instanceUrl: INSTANCE,
      email: "me@example.com",
      password: "secret",
      token: "t",
      tokenExpiresAt: Date.now() + 3_600_000,
    });
    answers = {
      "POST /import?async=1": [
        { status: 202, body: { task_id: "first" } },
        { status: 202, body: { task_id: "again" } },
      ],
      "GET /import/tasks/first": [{ body: NSFW_TASK }],
      "GET /import/tasks/again": [{ body: { status: "done", result: { id: "print1", import_outcome: "created" } } }],
    };
    tab = { status: 200, data: THING, signedIn: true };
  });

  afterEach(() => vi.useRealTimers());

  it("is read in the user's tab and imported again with what it read", async () => {
    const print = await importThing();

    expect(print?.id).toBe("print1");
    expect(scripted).toHaveLength(1);
    expect(scripted[0].target.tabId).toBe(7);
    expect(scripted[0].world).toBe("MAIN");
    expect(scripted[0].args).toEqual([
      "https://www.thingiverse.com/api",
      "3054643",
      "tv_access_token",
      "www.thingiverse.com",
    ]);
    expect(imports().map((request) => request.body)).toEqual([
      { url: THING_URL },
      { url: THING_URL, thingiverse_thing: THING },
    ]);
  });

  it("isn't read in the tab for any other failure, nor from an instance without the code", async () => {
    answers["GET /import/tasks/first"] = [
      { body: { status: "error", detail: "None of this Thing's files could be downloaded.", http_status: 400 } },
    ];

    await expect(importThing()).rejects.toThrow("None of this Thing's files could be downloaded.");
    expect(scripted).toHaveLength(0);
    expect(imports()).toHaveLength(1);
  });

  it.each([
    [
      "signed out",
      { status: 403, data: { error: "Thing has been marked as NSFW and user is not logged in" } },
      /Sign in on thingiverse\.com/,
    ],
    [
      "hiding NSFW",
      {
        status: 403,
        data: { error: "Thing has been marked as NSFW and user has selected that they don't want to see that" },
      },
      /NSFW content turned off/,
    ],
    ["with an expired sign-in", { status: 401, data: { error: "Unauthorized" } }, /sign-in in this tab has expired/],
  ])("says what to do in a tab %s, importing nothing more", async (_case, answer, message) => {
    tab = { signedIn: true, ...answer };

    await expect(importThing()).rejects.toThrow(message);
    expect(imports()).toHaveLength(1);
  });

  it("says it couldn't read the Thing where the tab can't be scripted", async () => {
    tab = new Error("Cannot access contents of the page");

    await expect(importThing()).rejects.toThrow(/Couldn't read this Thing on thingiverse\.com \(Cannot access/);
    expect(imports()).toHaveLength(1);
  });
});
