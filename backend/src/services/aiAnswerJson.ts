import type { ToolCall } from "./aiToolChat";

/**
 * An answer's JSON object. Providers that ignore response_format (Xiaomi MiMo) wrap the object in prose or markdown,
 * e.g. `**{...}**`; the outermost braces are tried when the whole text doesn't parse. undefined when neither does.
 */
export function parseAnswerJson(text: string): unknown {
  const unfenced = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    return JSON.parse(unfenced);
  } catch {
    const start = unfenced.indexOf("{");
    const end = unfenced.lastIndexOf("}");
    if (start === -1 || end <= start) return undefined;
    try {
      return JSON.parse(unfenced.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }
}

/** A call with its arguments read: JSON text, or an object from the providers that send one. */
export function toolCall(id: string, name: string, given: unknown): ToolCall {
  if (given && typeof given === "object" && !Array.isArray(given))
    return { id, name, args: given as Record<string, unknown> };
  try {
    const parsed: unknown = JSON.parse(typeof given === "string" && given.trim() ? given : "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return { id, name, args: parsed as Record<string, unknown> };
  } catch {
    // Falls through to an invalid call.
  }
  return { id, name, args: {}, invalid: String(given).slice(0, 200) };
}
