import { describe, expect, it } from "vitest";
import { screenForStatus, waitEnded } from "./AccountDialog";

describe("screenForStatus", () => {
  it("shows the account once its status says it's connected, or setting the app up once it says it isn't", () => {
    expect(screenForStatus("app", true)).toBe("done");
    expect(screenForStatus("done", false)).toBe("app");
  });

  it("leaves a sign-in started in the dialog going", () => {
    expect(screenForStatus("allow", true)).toBe("allow");
    expect(screenForStatus("allow", false)).toBe("allow");
  });
});

describe("waitEnded", () => {
  it("tells a sign-in answered from one left unanswered past its time, though an older one is still connected", () => {
    expect(waitEnded({ status: "connected", account: "maker", pending: false, timedOut: false })).toBe("answered");
    expect(waitEnded({ status: "connected", account: "maker", pending: false, timedOut: true })).toBe("timedOut");
    expect(waitEnded({ status: "disconnected", account: null, pending: false, timedOut: true })).toBe("timedOut");
    // Answered, then turned down by Thingiverse before the dialog looked: the account shows it.
    expect(waitEnded({ status: "expired", account: "maker", pending: false, timedOut: false })).toBe("answered");
  });

  it("isn't over while it waits, or before anything is connected", () => {
    expect(waitEnded({ status: "connected", account: "maker", pending: true, timedOut: false })).toBeNull();
    expect(waitEnded({ status: "disconnected", account: null, pending: false, timedOut: false })).toBeNull();
    expect(waitEnded(undefined)).toBeNull();
  });
});
