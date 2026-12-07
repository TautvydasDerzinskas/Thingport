import { describe, expect, it, vi } from "vitest";

// The cookie as chrome.cookies has it: there, gone, or a lookup that failed.
let cookie: { value: string } | null = null;
let fails = false;

vi.stubGlobal("chrome", {
  cookies: {
    get: async () => {
      if (fails) throw new Error("No host permission");
      return cookie;
    },
  },
});

const { printablesSession } = await import("./session");

const TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjF9.c2ln";

describe("Printables' sign-in, read from its cookie", () => {
  it("sends the access token while there is one", async () => {
    fails = false;
    cookie = { value: TOKEN };
    expect(await printablesSession.read()).toEqual({ value: TOKEN, body: { token: TOKEN } });
  });

  it("says signed out only when the cookie is gone, and nothing when it couldn't be read", async () => {
    fails = false;
    cookie = null;
    expect(await printablesSession.read()).toBeNull();
    fails = true;
    expect(await printablesSession.read()).toBeUndefined();
  });
});
