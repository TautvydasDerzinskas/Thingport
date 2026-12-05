import type { Print } from "../../api/prints";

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

/** Where Escape belongs to something else: typing, or a dialog, menu or list that closes on it. */
const OWNS_ESCAPE =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="dialog"], [role="menu"], [role="listbox"]';

/** Whether Escape pressed anywhere on the page puts the question away, as × does. */
export function escapeHidesAsk(event: Pick<KeyboardEvent, "key" | "defaultPrevented" | "target">): boolean {
  if (event.key !== "Escape" || event.defaultPrevented) return false;
  const target = event.target as { closest?: (selector: string) => unknown } | null;
  return !target?.closest?.(OWNS_ESCAPE);
}
