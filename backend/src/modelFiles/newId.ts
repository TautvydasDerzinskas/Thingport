import { randomBytes } from "node:crypto";

let counter = 0;

/** An id shaped as Prisma's cuid() gives one (25 characters, "c" first, ordered by time), for a row whose id is needed
 *  before it's written: a new model's files are placed under its id before its row commits with them (Journal 1). */
export function newRowId(): string {
  counter = (counter + 1) % 36 ** 4;
  const time = Date.now().toString(36).padStart(8, "0").slice(-8);
  const count = counter.toString(36).padStart(4, "0");
  const random = BigInt(`0x${randomBytes(8).toString("hex")}`)
    .toString(36)
    .padStart(12, "0")
    .slice(-12);
  return `c${time}${count}${random}`;
}
