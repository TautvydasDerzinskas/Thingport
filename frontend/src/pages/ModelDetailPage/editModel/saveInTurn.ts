import type { Print } from "../../../api/prints";

/** Runs each save in turn until one fails, keeping the newest model any of them answered with: a failure after some
 *  saved still hands on what they saved. */
export async function saveInTurn(
  steps: readonly (() => Promise<{ print?: Print }>)[],
): Promise<{ latest?: Print; error?: unknown }> {
  let latest: Print | undefined;
  for (const step of steps) {
    try {
      latest = (await step()).print ?? latest;
    } catch (error) {
      return { latest, error };
    }
  }
  return { latest };
}
