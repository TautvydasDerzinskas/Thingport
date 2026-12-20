import { describe, expect, it } from "vitest";
import { listedSizeBytes } from "../src/files/listedFiles";

// Files as a site's page lists them (files/listedFiles.ts).

describe("a file as a site lists it", () => {
  it("reads its size as the page writes it", () => {
    expect(
      ["826 Bytes", "1 Byte", "92.8 KB", "11.5 MB", "1.42 GB", "0 Bytes", "12 b", "big", "", "1,2 KB"].map(
        listedSizeBytes,
      ),
    ).toEqual([
      826,
      1,
      Math.round(92.8 * 1024),
      Math.round(11.5 * 1024 ** 2),
      Math.round(1.42 * 1024 ** 3),
      0,
      12,
      null,
      null,
      null,
    ]);
  });
});
