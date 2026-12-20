import { describe, expect, it } from "vitest";
import { queueStep } from "./ToastProvider";

describe("the toast queue", () => {
  it("shows the first waiting toast while none is on screen", () => {
    expect(queueStep(1, null, false)).toBe("show");
  });

  it("closes the toast on screen as soon as another waits", () => {
    expect(queueStep(1, { message: "Uploaded" }, true)).toBe("close");
  });

  it("leaves a kept toast on screen until it times out or is closed, though others wait", () => {
    expect(queueStep(2, { message: "Guide.pdf wasn't added", keep: true }, true)).toBe("wait");
  });

  it("waits for a closing toast to finish leaving, and does nothing with none waiting", () => {
    expect(queueStep(1, { message: "Uploaded" }, false)).toBe("wait");
    expect(queueStep(0, { message: "Uploaded" }, true)).toBe("wait");
  });
});
