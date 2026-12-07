import { describe, expect, it } from "vitest";
import type { Author } from "../../api/authors";
import { licenseOutcome, withLicenseOutcome, type LicenseRetries } from "./licenseRetry";

const author = (version: number, createdAt = "2026-12-01T00:00:00.000Z"): Author => ({
  id: "a",
  provider: "printables",
  external_id: "a",
  name: `Name ${version}`,
  handle: null,
  bio: null,
  bio_translated: null,
  links: [],
  avatar_url: null,
  background_url: null,
  is_linked: false,
  profile_url: null,
  version,
  created_at: createdAt,
});
const none: LicenseRetries = new Map();
const left = (retries: LicenseRetries) => retries.get("a")?.left ?? false;

describe("withLicenseOutcome", () => {
  it("keeps a later save's failure when an earlier save's success comes back after it", () => {
    const failedLater = withLicenseOutcome(none, author(6), true);
    expect(left(withLicenseOutcome(failedLater, author(5), false))).toBe(true);
  });

  it("clears it on a Retry that went through, which comes with the copy the failed save left", () => {
    const failed = withLicenseOutcome(none, author(5), true);
    expect(left(withLicenseOutcome(failed, author(5), false))).toBe(false);
  });

  it("takes a later save's outcome either way, and one for an author made again after being deleted", () => {
    const failed = withLicenseOutcome(none, author(5), true);
    expect(left(withLicenseOutcome(failed, author(6), false))).toBe(false);
    expect(left(withLicenseOutcome(failed, author(1, "2026-12-02T00:00:00.000Z"), false))).toBe(false);
  });

  it("hands back the same map when nothing changes", () => {
    const failed = withLicenseOutcome(none, author(5), true);
    expect(withLicenseOutcome(failed, author(5), true)).toBe(failed);
    expect(withLicenseOutcome(failed, author(4), false)).toBe(failed);
  });
});

describe("licenseOutcome", () => {
  it("says nothing of LICENSE.txt after a save without the name, and keeps the Retry an earlier one left", () => {
    expect(licenseOutcome(false, { bio: "New bio" }, false, true)).toEqual({ left: null, retryLeft: true });
    expect(licenseOutcome(false, { links: [] }, false, false)).toEqual({ left: null, retryLeft: false });
  });

  it("speaks for a save with the name, and for a Retry", () => {
    expect(licenseOutcome(false, { name: "Renamed" }, true, false)).toEqual({ left: true, retryLeft: true });
    expect(licenseOutcome(false, { name: null }, false, true)).toEqual({ left: false, retryLeft: false });
    expect(licenseOutcome(true, {}, false, true)).toEqual({ left: false, retryLeft: false });
  });
});
