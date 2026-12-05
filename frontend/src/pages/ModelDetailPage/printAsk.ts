import type { Print, PrintRecord } from "../../api/prints";

type Ask = NonNullable<Print["print_ask"]>;
export type PrintAskMode = { kind: "ask"; ask: Ask } | { kind: "done" };

/** What the "Did you print it?" toast shows: the confirmation right after its "Yes", else the question while the
 *  unprinted model waits for an answer, unless × put that one away (`laterAt`, its `at`). */
export function printAskMode(
  print: Pick<Print, "print_count" | "print_ask">,
  laterAt: string | null,
  confirming: boolean,
): PrintAskMode | null {
  if (confirming) return { kind: "done" };
  const ask = print.print_count > 0 ? null : (print.print_ask ?? null);
  return ask && ask.at !== laterAt ? { kind: "ask", ask } : null;
}

/** The record made last, which "Add details" opens. */
export function newestRecord(records: PrintRecord[]): PrintRecord | null {
  return records.reduce<PrintRecord | null>(
    (latest, record) => (!latest || record.createdAt > latest.createdAt ? record : latest),
    null,
  );
}
