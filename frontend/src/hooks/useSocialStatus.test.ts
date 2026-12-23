import { afterEach, describe, expect, it, vi } from "vitest";
import type { SocialStatus } from "../api/social";

const status = vi.fn<() => Promise<SocialStatus>>();
vi.mock("../api/social", () => ({ socialApi: { status: () => status() } }));

const ON: SocialStatus = {
  enabled: true,
  explore: true,
  chats: false,
  federation: false,
  instance_host: null,
  achievements: false,
  share_links: false,
  has_share_links: false,
};
const OFF: SocialStatus = {
  enabled: false,
  explore: false,
  chats: false,
  federation: false,
  instance_host: null,
  achievements: false,
  share_links: false,
  has_share_links: false,
};

// The status is kept for the whole page, so each test gets the module afresh.
async function freshModule() {
  vi.resetModules();
  return import("./useSocialStatus");
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  status.mockReset();
  vi.useRealTimers();
});

describe("social status", () => {
  it("drops an answer asked for before an admin changed the setting", async () => {
    const { refreshSocialStatus, subscribeSocialStatus } = await freshModule();
    let answerOld: (value: SocialStatus) => void = () => undefined;
    status.mockReturnValueOnce(new Promise((resolve) => (answerOld = resolve))).mockResolvedValueOnce(ON);
    const heard: SocialStatus[] = [];
    subscribeSocialStatus((value) => heard.push(value));

    refreshSocialStatus();
    answerOld(OFF);
    await settle();

    expect(status).toHaveBeenCalledTimes(2);
    expect(heard).not.toContainEqual(OFF);
    expect(heard.at(-1)).toEqual(ON);
  });

  it("asks again a little after a failed answer, and tells everyone", async () => {
    vi.useFakeTimers();
    const { subscribeSocialStatus } = await freshModule();
    status.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(ON);
    const heard: SocialStatus[] = [];
    subscribeSocialStatus((value) => heard.push(value));

    await vi.advanceTimersByTimeAsync(0);
    expect(heard.at(-1)).toEqual(OFF);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(heard.at(-1)).toEqual(ON);
  });
  it("stops asking again once nothing shows it", async () => {
    vi.useFakeTimers();
    const { subscribeSocialStatus } = await freshModule();
    status.mockRejectedValue(new Error("down"));
    const stop = subscribeSocialStatus(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(status).toHaveBeenCalledTimes(1);
  });
  it("asks anew for whoever signs in next", async () => {
    const { subscribeSocialStatus } = await freshModule();
    status.mockResolvedValueOnce({ ...ON, has_share_links: true }).mockResolvedValueOnce(ON);
    const signOut = subscribeSocialStatus(() => undefined);
    await settle();
    signOut();
    const heard: SocialStatus[] = [];
    subscribeSocialStatus((value) => heard.push(value));
    await settle();
    expect(heard).toContainEqual(ON);
    expect(heard).not.toContainEqual({ ...ON, has_share_links: true });
  });
  it("doesn't ask again for a failure a refresh has already answered", async () => {
    vi.useFakeTimers();
    const { refreshSocialStatus, subscribeSocialStatus } = await freshModule();
    status.mockRejectedValueOnce(new Error("down")).mockResolvedValue(ON);
    subscribeSocialStatus(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    refreshSocialStatus();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(status).toHaveBeenCalledTimes(2);
  });
  it("doesn't retry a request a refresh replaced, when it fails afterwards", async () => {
    vi.useFakeTimers();
    const { refreshSocialStatus, subscribeSocialStatus } = await freshModule();
    let failOld: (reason: Error) => void = () => undefined;
    status.mockReturnValueOnce(new Promise((_, reject) => (failOld = reject))).mockResolvedValue(ON);
    const heard: SocialStatus[] = [];
    subscribeSocialStatus((value) => heard.push(value));
    const fresh = refreshSocialStatus();
    await vi.advanceTimersByTimeAsync(0);
    failOld(new Error("down"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(status).toHaveBeenCalledTimes(2);
    // The failure isn't heard as "off", and the refresh answers with what it found.
    expect(heard).not.toContainEqual(OFF);
    expect(heard.at(-1)).toEqual(ON);
    expect(await fresh).toEqual(ON);
  });

  it("answers a tool with the status now: asked again once the last answer is over a minute old", async () => {
    vi.useFakeTimers();
    const { readSocialStatus } = await freshModule();
    status.mockResolvedValueOnce(ON).mockResolvedValueOnce(OFF);
    expect(await readSocialStatus()).toEqual(ON);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await readSocialStatus()).toEqual(ON);
    expect(status).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await readSocialStatus()).toEqual(OFF);
    expect(status).toHaveBeenCalledTimes(2);
  });
});
