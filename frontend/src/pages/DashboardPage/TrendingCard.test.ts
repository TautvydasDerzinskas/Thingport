import { describe, expect, it } from "vitest";
import type { ProviderState } from "../../api/providers";
import type { TrendingResult } from "../../api/dashboard";
import { keptFor, signInsKey, withoutSetups, type Kept } from "./TrendingCard";

const setup = { status: "needsSetup", setup: "thingiverseToken", moreUrl: "https://www.thingiverse.com/" } as const;
const listed = {
  status: "ok",
  kind: "models",
  moreUrl: "https://www.printables.com/",
  models: [],
} as unknown as TrendingResult;

describe("withoutSetups", () => {
  it("drops the setups asked for, so they're asked again, and keeps the rest", () => {
    expect(withoutSetups({ thingiverse: setup, printables: listed, makerworld: "failed" })).toEqual({
      printables: listed,
      makerworld: "failed",
    });
  });

  it("gives back the same results when there's no setup in them", () => {
    const results = { printables: listed };
    expect(withoutSetups(results)).toBe(results);
  });
});

describe("signInsKey", () => {
  const state = (status: "connected" | "disconnected"): ProviderState[] => [
    {
      id: "thingiverse",
      enabled: true,
      slots: { default: { status: "disconnected", account: null }, publish: { status, account: null } },
    },
  ];

  it("changes when a sign-in does", () => {
    expect(signInsKey(state("connected"))).not.toBe(signInsKey(state("disconnected")));
    expect(signInsKey(state("connected"))).toBe(signInsKey(state("connected")));
  });
});

describe("keptFor", () => {
  const ask = (fields: Partial<Kept>): Kept => ({ at: 0, result: Promise.resolve(listed), signIns: "a", ...fields });

  it("doesn't reuse an ask not answered yet once a sign-in has changed, but reuses a list", () => {
    expect(keptFor(ask({}), "b", 1)).toBe(false);
    expect(keptFor(ask({}), "a", 1)).toBe(true);
    expect(keptFor(ask({ listed: true }), "b", 1)).toBe(true);
  });

  it("reuses one asked before the sign-ins were known, and nothing past its time", () => {
    expect(keptFor(ask({ signIns: "" }), "b", 1)).toBe(true);
    expect(keptFor(ask({ listed: true }), "a", 10 * 60 * 1000)).toBe(false);
    expect(keptFor(undefined, "a", 1)).toBe(false);
  });
});
