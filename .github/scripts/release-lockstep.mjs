// The semantic-release config backend/ and frontend/ extend, so the two always share one version: the next version is
// decided by the commits in either folder, while each project's notes, CHANGELOG.md and thingport-<project>-vX.Y.Z tag
// still hold only its own. Installed versions read both changelogs and manual-image.yml checks out both tags.

import { execFileSync } from "node:child_process";
import path from "node:path";
import { analyzeCommits as analyze } from "@semantic-release/commit-analyzer";
import { fail, generateNotes, success, tagFormat } from "semantic-release-monorepo";

const APP_FOLDERS = ["backend/", "frontend/"];
const TYPES = [null, "patch", "minor", "major"];

/** The release type that takes version `from` to `to` in one step, or null when none does. */
export function stepTo(from, to) {
  const [major, minor, patch] = from.split(".").map(Number);
  const next = { patch: `${major}.${minor}.${patch + 1}`, minor: `${major}.${minor + 1}.0`, major: `${major + 1}.0.0` };
  return Object.keys(next).find((type) => next[type] === to) ?? null;
}

/**
 * The release type for a project at `own`, whose commits call for `type`, when the other project is at `other`. Two
 * releases of main at once can leave one project a release behind the other: it then releases up to the other's
 * version, with no commits of its own, so the two meet again.
 */
export function sharedType(type, own, other) {
  const catchUp = own && other ? stepTo(own, other) : null;
  return TYPES.indexOf(catchUp) > TYPES.indexOf(type ?? null) ? catchUp : (type ?? null);
}

function compareVersions(a, b) {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** The newest version the other app project was released as, from its tags on this branch. */
function otherVersion(cwd) {
  const other = path.basename(cwd) === "backend" ? "frontend" : "backend";
  const prefix = `thingport-${other}-v`;
  const tags = execFileSync("git", ["tag", "--merged", "HEAD", "--list", `${prefix}*`], { cwd, encoding: "utf8" });
  const versions = tags
    .split("\n")
    .map((tag) => tag.slice(prefix.length))
    .filter((version) => /^\d+\.\d+\.\d+$/.test(version));
  return versions.toSorted(compareVersions).at(-1) ?? null;
}

function touchesApp(hash) {
  const files = execFileSync("git", ["diff-tree", "--root", "--no-commit-id", "--name-only", "-r", hash], {
    encoding: "utf8",
  });
  return files.split("\n").some((file) => APP_FOLDERS.some((folder) => file.startsWith(folder)));
}

export const analyzeCommits = [
  async function lockstepAnalyzeCommits(pluginConfig, context) {
    const commits = context.commits.filter((commit) => touchesApp(commit.hash));
    context.logger.log("Found %s commits in backend/ or frontend/ since the last release", commits.length);
    const type = await analyze(pluginConfig, { ...context, commits });
    const own = context.lastRelease?.version ?? null;
    const other = otherVersion(context.cwd);
    const shared = sharedType(type, own, other);
    if (shared !== (type ?? null)) context.logger.log("The other project is at %s: releasing up to it", other);
    return shared;
  },
];

export { fail, generateNotes, success, tagFormat };
