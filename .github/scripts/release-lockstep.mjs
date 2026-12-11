// The semantic-release config backend/ and frontend/ extend, so the two always share one version: the next version is
// decided by the commits in either folder, while each project's notes, CHANGELOG.md and thingport-<project>-vX.Y.Z tag
// still hold only its own. Installed versions read both changelogs and manual-image.yml checks out both tags.

import { execFileSync } from "node:child_process";
import { analyzeCommits as analyze } from "@semantic-release/commit-analyzer";
import { fail, generateNotes, success, tagFormat } from "semantic-release-monorepo";

const APP_FOLDERS = ["backend/", "frontend/"];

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
    return analyze(pluginConfig, { ...context, commits });
  },
];

export { fail, generateNotes, success, tagFormat };
