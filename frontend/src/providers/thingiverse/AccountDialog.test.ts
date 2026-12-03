import { describe, expect, it } from "vitest";
import { screenForStatus } from "./AccountDialog";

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
