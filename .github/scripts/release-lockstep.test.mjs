// Run with: node --test .github/scripts/
import { test } from "node:test";
import assert from "node:assert/strict";
import { sharedType, stepTo } from "./release-lockstep.mjs";

test("stepTo names the one release that reaches a version", () => {
  assert.equal(stepTo("1.4.1", "1.4.2"), "patch");
  assert.equal(stepTo("1.4.1", "1.5.0"), "minor");
  assert.equal(stepTo("1.4.1", "2.0.0"), "major");
  assert.equal(stepTo("1.4.1", "1.4.3"), null);
  assert.equal(stepTo("1.4.1", "1.4.1"), null);
});

test("in step, a project releases what its commits call for", () => {
  assert.equal(sharedType(null, "1.4.1", "1.4.1"), null);
  assert.equal(sharedType("minor", "1.4.1", "1.4.1"), "minor");
  // The other project released first in the same run.
  assert.equal(sharedType("patch", "1.4.0", "1.4.1"), "patch");
  assert.equal(sharedType("minor", "1.4.0", "1.5.0"), "minor");
  // The first release of a project.
  assert.equal(sharedType("minor", null, "1.4.1"), "minor");
});

test("a project a release behind catches up without commits of its own", () => {
  // Fix A released the backend as 1.4.1; the frontend's release took fix B as well, as 1.4.1; B's run then released the
  // backend as 1.4.2, leaving the frontend with no commits since its tag.
  assert.equal(sharedType(null, "1.4.1", "1.4.2"), "patch");
  assert.equal(sharedType(null, "1.4.1", "1.5.0"), "minor");
  assert.equal(sharedType("patch", "1.4.1", "1.5.0"), "minor");
});

test("a project ahead, or more than a release behind, goes by its commits", () => {
  assert.equal(sharedType(null, "1.4.2", "1.4.1"), null);
  assert.equal(sharedType("patch", "1.4.2", "1.4.1"), "patch");
  assert.equal(sharedType(null, "1.4.0", "1.6.0"), null);
});
