// Checks a whole library against the rules the storage tests end on (tests/harness/invariants.ts):
// - every row's file is there at its size;
// - every file under a user's folder is a row's, or a picture of the model whose folder it's in;
// - no two rows share a path;
// - plates are named and numbered as the app numbers them;
// - no operation on a model's files is left RUNNING.
// Read-only. Run it from backend/ on a scratch copy of a real library, never a live instance's database:
//
//   DATABASE_URL=postgresql://…/copy FILE_STORAGE=/path/to/copy npm run storage:check
//   … npm run storage:check -- --all     # every violation, not the first 10 of each rule
//
// Exits 1 when anything breaks a rule.

import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { checkLibraryInvariants, type Violation } from "../tests/harness/invariants";

const all = process.argv.includes("--all");
const SHOWN = 10;

async function main() {
  const users = await prisma.user.findMany({ select: { id: true }, orderBy: { id: "asc" } });
  console.log(`Checking ${await prisma.print.count()} models of ${users.length} users in ${STORAGE}`);
  const found = await checkLibraryInvariants({ userIds: users.map((user) => user.id), everyOperation: true });
  const byRule = new Map<string, Violation[]>();
  for (const one of found) {
    const list = byRule.get(one.rule);
    if (list) list.push(one);
    else byRule.set(one.rule, [one]);
  }
  for (const [rule, list] of [...byRule].toSorted(([a], [b]) => a.localeCompare(b))) {
    console.log(`\n${rule}: ${list.length}`);
    for (const one of all ? list : list.slice(0, SHOWN)) {
      const where = [one.path, one.printId && `model ${one.printId}`, one.id && `row ${one.id}`, one.detail];
      console.log(`  ${where.filter(Boolean).join(" · ")}`);
    }
    if (!all && list.length > SHOWN) console.log(`  … and ${list.length - SHOWN} more (--all lists them)`);
  }
  console.log(found.length ? `\n${found.length} violations.` : "\nThe library is whole.");
  if (found.length) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
