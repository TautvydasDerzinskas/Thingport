import { describe, expect, it } from "vitest";
import type { Author } from "../../api/authors";
import {
  keepLicenseRetries,
  keptLicenseRetries,
  licenseOutcome,
  nextLicenseRequest,
  withLicenseOutcome,
  type LicenseRetries,
} from "./licenseRetry";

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
    const failedLater = withLicenseOutcome(none, author(6), true, 2);
    expect(left(withLicenseOutcome(failedLater, author(5), false, 1))).toBe(true);
  });

  it("clears it on a Retry that went through, which comes with the copy the failed save left", () => {
    const failed = withLicenseOutcome(none, author(5), true, 1);
    expect(left(withLicenseOutcome(failed, author(5), false, 2))).toBe(false);
  });

  it("keeps a later Retry's success when an earlier one's failure comes back after it, with the same copy", () => {
    const repaired = withLicenseOutcome(none, author(5), false, 3);
    expect(left(withLicenseOutcome(repaired, author(5), true, 2))).toBe(false);
    // And one sent later still counts after an answer that changed nothing.
    const again = withLicenseOutcome(repaired, author(5), false, 5);
    expect(left(withLicenseOutcome(again, author(5), true, 4))).toBe(false);
  });

  it("takes a later save's outcome either way, and one for an author made again after being deleted", () => {
    const failed = withLicenseOutcome(none, author(5), true, 2);
    expect(left(withLicenseOutcome(failed, author(6), false, 1))).toBe(false);
    expect(left(withLicenseOutcome(failed, author(1, "2026-12-02T00:00:00.000Z"), false, 1))).toBe(false);
  });

  it("hands back the same map for an answer it doesn't take", () => {
    const failed = withLicenseOutcome(none, author(5), true, 2);
    expect(withLicenseOutcome(failed, author(5), false, 1)).toBe(failed);
    expect(withLicenseOutcome(failed, author(4), false, 3)).toBe(failed);
  });

  it("numbers requests in the order they're sent", () => {
    const first = nextLicenseRequest();
    expect(nextLicenseRequest()).toBeGreaterThan(first);
  });
});

describe("keptLicenseRetries", () => {
  it("hands the page what was kept, for when it's come back to after a model's page", () => {
    const failed = withLicenseOutcome(none, author(5), true, nextLicenseRequest());
    keepLicenseRetries(failed);
    expect(left(keptLicenseRetries())).toBe(true);
    keepLicenseRetries(none);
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
