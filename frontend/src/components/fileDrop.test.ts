import { describe, expect, it } from "vitest";
import { dragAction } from "./fileDrop";

describe("a drag over a drop zone", () => {
  it("takes files, holds them back while the zone is disabled, and lets anything else pass", () => {
    expect(dragAction(["Files"], false)).toBe("take");
    // Held, not passed: passed on, the browser would open the file in the page's place.
    expect(dragAction(["Files"], true)).toBe("hold");
    expect(dragAction(["text/plain"], false)).toBe("pass");
    expect(dragAction(["text/plain"], true)).toBe("pass");
  });
});
