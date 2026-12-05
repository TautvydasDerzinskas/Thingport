import type { TFunction } from "i18next";
import type { Notification } from "../../api/notifications";
import type { Tool } from "../../api/tools";
import { translator } from "../../sdk/labels";
import { achievementDef, achievementName, tierLabel } from "../../constants/achievements";

/** The title in the reader's language from the message the server sent with it, or its English title for a kind not
 *  translated yet and for one written before. Names come through as they were. */
export function notificationTitle(notification: Notification, t: TFunction): string {
  const { message } = notification;
  if (!message) return notification.title;
  return t(`notifications.messages.${message.key}`, {
    ...message.values,
    ...achievementValues(message, t),
    defaultValue: notification.title,
  });
}

/** A tool's notification (a helper changed one of the reader's entries) in the reader's language, from the tool's own
 *  labels; its English title where the tool, or its label, isn't there any more. */
export function toolNotificationTitle(
  notification: Notification,
  tools: readonly Pick<Tool, "id" | "locales">[] | undefined,
  language: string,
): string {
  const values = notification.message?.values ?? {};
  const tool = tools?.find((candidate) => candidate.id === values.toolId);
  const key = values.toolKey;
  if (!tool || typeof key !== "string") return notification.title;
  const text = translator(tool.locales ?? {}, language)(key, values);
  return text === key ? notification.title : text;
}

export type ToolTone = "success" | "error" | "warning" | "info";
const TOOL_TONES: readonly string[] = ["success", "error", "warning", "info"];

/** How a tool's notification says its news went, for its icon's colour: null for any other notification or word. */
export function toolNotificationTone(notification: Notification): ToolTone | null {
  const tone = notification.type === "tool" ? notification.message?.values?.tone : undefined;
  return typeof tone === "string" && TOOL_TONES.includes(tone) ? (tone as ToolTone) : null;
}

/** An achievement's name and tier, from its id: names are this app's to translate, not the server's to send. */
function achievementValues(message: NonNullable<Notification["message"]>, t: TFunction): Record<string, string> {
  if (message.key !== "achievementUnlocked") return {};
  const def = achievementDef(String(message.values?.badge ?? ""));
  const tier = Number(message.values?.tier ?? 0);
  return def ? { name: achievementName(def, t), tier: tierLabel(def, tier, t) } : {};
}
