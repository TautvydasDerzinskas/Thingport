import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { expect } from "vitest";

/** Writes over the first byte of `file` in place and puts its modified time back to the nanosecond (`touch -r` from a
 *  `cp -p` of it), checked, so only its change time tells the write. It waits a moment first: a disk that keeps change
 *  times by a clock's tick still moves it. */
export async function rewriteKeepingTime(file: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
  const before = fs.statSync(file, { bigint: true });
  execFileSync("cp", ["-p", file, `${file}.times`]);
  const fd = fs.openSync(file, "r+");
  try {
    const first = Buffer.alloc(1);
    fs.readSync(fd, first, 0, 1, 0);
    fs.writeSync(fd, Buffer.from([first[0] ^ 0xff]), 0, 1, 0);
  } finally {
    fs.closeSync(fd);
  }
  execFileSync("touch", ["-m", "-r", `${file}.times`, file]);
  fs.rmSync(`${file}.times`);
  const after = fs.statSync(file, { bigint: true });
  expect([after.size, after.mtimeNs]).toEqual([before.size, before.mtimeNs]);
  expect(after.ctimeNs).not.toBe(before.ctimeNs);
}
