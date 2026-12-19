import assert from "node:assert/strict";
import { test } from "node:test";
import { isPublished } from "./posts.mjs";

const now = new Date("2026-12-24T06:00:00Z");
const at = (iso, extra = {}) => ({ pubDate: new Date(iso), ...extra });

test("a draft is hidden, whatever its date or preview", () => {
  assert.equal(isPublished(at("2020-01-01", { draft: true }), now), false);
  assert.equal(isPublished(at("2030-01-01", { draft: true }), now, true), false);
});

test("a post dated in the past is shown", () => {
  assert.equal(isPublished(at("2026-01-01"), now), true);
});

test("a post dated earlier today is shown", () => {
  assert.equal(isPublished(at("2026-12-24"), now), true);
});

test("a post dated exactly now is shown", () => {
  assert.equal(isPublished(at("2026-12-24T06:00:00Z"), now), true);
});

test("a post dated tomorrow is hidden", () => {
  assert.equal(isPublished(at("2026-12-25"), now), false);
});

test("a post dated tomorrow is shown in preview", () => {
  assert.equal(isPublished(at("2026-12-25"), now, true), true);
});
