// Intl calls it just "Chinese", which leaves the script to the AI.
const NAMES: Record<string, string> = { zh: "Simplified Chinese" };

/** A language in English, as an AI is told it: "de" is German. Null for a code that isn't a language's. */
export function englishLanguageName(code: string): string | null {
  if (Object.hasOwn(NAMES, code)) return NAMES[code];
  try {
    return new Intl.DisplayNames(["en"], { type: "language", fallback: "none" }).of(code) ?? null;
  } catch {
    return null;
  }
}
