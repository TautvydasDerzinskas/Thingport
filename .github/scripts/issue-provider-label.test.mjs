// Run with: node --test .github/scripts/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { formAnswer, labelChanges, providerLabels } from "./issue-provider-label.mjs";

// A body as GitHub writes an issue form: "### <label>", a blank line, the answer, a blank line, for each question.
const form = (answers) =>
  Object.entries(answers)
    .map(([label, answer]) => `### ${label}\n\n${answer === "" ? "_No response_" : answer}\n\n`)
    .join("")
    .trimEnd();

const bug = (provider) =>
  form({ "What happened?": "It broke.\nTwice.", Provider: provider, "Instance version": "1.9.0" });

// formAnswer

test("formAnswer returns the trimmed answer between its heading and the next one", () => {
  assert.equal(formAnswer(bug("MakerWorld"), "Provider"), "MakerWorld");
  assert.equal(formAnswer(bug("MakerWorld"), "What happened?"), "It broke.\nTwice.");
});

test("formAnswer returns the answer of the last question", () => {
  assert.equal(formAnswer(bug("MakerWorld"), "Instance version"), "1.9.0");
});

test("formAnswer is null when the heading is missing", () => {
  assert.equal(formAnswer(bug("MakerWorld"), "Browser"), null);
});

test("formAnswer is null for an empty answer or _No response_", () => {
  assert.equal(formAnswer("### Provider\n\n\n\n### Next\n\nx", "Provider"), null);
  assert.equal(formAnswer(bug(""), "Provider"), null);
});

test("formAnswer is null for a null or undefined body", () => {
  assert.equal(formAnswer(null, "Provider"), null);
  assert.equal(formAnswer(undefined, "Provider"), null);
});

test("formAnswer reads Windows line endings like Unix ones", () => {
  const crlf = bug("MakerWorld").replace(/\n/g, "\r\n");
  assert.equal(formAnswer(crlf, "Provider"), "MakerWorld");
  assert.equal(formAnswer(crlf, "What happened?"), "It broke.\nTwice.");
  assert.ok(!formAnswer(crlf, "What happened?").includes("\r"));
});

test("formAnswer doesn't end an answer at a deeper heading", () => {
  const body = "### Notes\n\nfirst\n#### Detail\nsecond\n\n### Provider\n\nPrintables";
  assert.equal(formAnswer(body, "Notes"), "first\n#### Detail\nsecond");
});

// providerLabels

const BLOCK = [
  "- name: other",
  "  color: ffffff",
  "  description: not a provider",
  "# providers:labels",
  '- name: "provider: Alpha"',
  '  color: "0e8a16"',
  '  description: "Problems with Alpha, \\"quoted\\""',
  "- name: provider: Beta",
  "  color: 1d76db",
  "  description: Plain values",
  "# /providers:labels",
  "- name: after",
  "  color: 000000",
  "  description: also outside",
  "",
].join("\n");

test("providerLabels reads quoted and unquoted values from the block only", () => {
  assert.deepEqual(providerLabels(BLOCK), [
    { name: "provider: Alpha", color: "0e8a16", description: 'Problems with Alpha, "quoted"' },
    { name: "provider: Beta", color: "1d76db", description: "Plain values" },
  ]);
});

test("providerLabels reads Windows line endings", () => {
  assert.deepEqual(providerLabels(BLOCK.replace(/\n/g, "\r\n")), providerLabels(BLOCK));
});

test("providerLabels throws when the block is missing", () => {
  assert.throws(() => providerLabels("- name: x\n  color: y\n  description: z\n"), /providers:labels/);
});

test("providerLabels finds the providers in the real labels.yml", () => {
  const labels = providerLabels(readFileSync(new URL("../labels.yml", import.meta.url), "utf8"));
  assert.ok(labels.length > 0);
  assert.ok(labels.every((label) => label.name.startsWith("provider: ")));
  assert.ok(labels.some((label) => label.name === "provider: MakerWorld"));
});

// labelChanges

const KNOWN = ["provider: MakerWorld", "provider: Thingiverse", "provider: Printables"];

test("an opened issue with a known provider gets its label", () => {
  assert.deepEqual(labelChanges({ action: "opened", body: bug("MakerWorld"), labels: ["bug"] }, KNOWN), {
    add: "provider: MakerWorld",
    remove: [],
  });
});

test("an opened issue with an unknown provider or none changes nothing", () => {
  const none = { add: null, remove: [] };
  assert.deepEqual(labelChanges({ action: "opened", body: bug("Nowhere"), labels: [] }, KNOWN), none);
  assert.deepEqual(labelChanges({ action: "opened", body: bug(""), labels: [] }, KNOWN), none);
});

test("a label the issue already has isn't added twice", () => {
  const labels = ["provider: MakerWorld"];
  assert.deepEqual(labelChanges({ action: "opened", body: bug("MakerWorld"), labels }, KNOWN), {
    add: null,
    remove: [],
  });
});

test("an edit that changes the provider adds the new label and removes the old one", () => {
  const issue = {
    action: "edited",
    body: bug("Thingiverse"),
    previousBody: bug("MakerWorld"),
    labels: ["provider: MakerWorld"],
  };
  assert.deepEqual(labelChanges(issue, KNOWN), { add: "provider: Thingiverse", remove: ["provider: MakerWorld"] });
});

test("an edit that clears the provider removes its label and adds nothing", () => {
  const issue = {
    action: "edited",
    body: bug(""),
    previousBody: bug("MakerWorld"),
    labels: ["provider: MakerWorld"],
  };
  assert.deepEqual(labelChanges(issue, KNOWN), { add: null, remove: ["provider: MakerWorld"] });
});

test("an edit that keeps the provider changes nothing", () => {
  const issue = {
    action: "edited",
    body: bug("MakerWorld"),
    previousBody: bug("MakerWorld"),
    labels: ["provider: MakerWorld"],
  };
  assert.deepEqual(labelChanges(issue, KNOWN), { add: null, remove: [] });
});

test("an edit doesn't remove an old label the issue no longer has", () => {
  const issue = { action: "edited", body: bug("Thingiverse"), previousBody: bug("MakerWorld"), labels: [] };
  assert.deepEqual(labelChanges(issue, KNOWN), { add: "provider: Thingiverse", remove: [] });
});

test("an edit of the title alone changes nothing", () => {
  const issue = { action: "edited", body: bug("MakerWorld"), previousBody: undefined, labels: [] };
  assert.deepEqual(labelChanges(issue, KNOWN), { add: null, remove: [] });
});

test("a label a maintainer added by hand is never removed", () => {
  const issue = {
    action: "edited",
    body: bug("Thingiverse"),
    previousBody: bug("MakerWorld"),
    labels: ["provider: MakerWorld", "provider: Printables", "bug"],
  };
  const { remove } = labelChanges(issue, KNOWN);
  assert.deepEqual(remove, ["provider: MakerWorld"]);
  assert.ok(!remove.includes("provider: Printables"));
});
