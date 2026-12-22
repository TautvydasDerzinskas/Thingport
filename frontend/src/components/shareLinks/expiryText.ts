import type { TFunction } from "i18next";
import type { ShareLink } from "../../api/shareLinks";

/** "Expires 21 Jan 2027", "Never expires" or "Expired". */
export function expiryText(link: Pick<ShareLink, "expires_at" | "expired">, t: TFunction, locale: string): string {
  if (link.expired) return t("models:shareLinks.expired");
  if (!link.expires_at) return t("models:shareLinks.neverExpires");
  const date = new Date(link.expires_at).toLocaleDateString(locale, { dateStyle: "medium" });
  return t("models:shareLinks.expiresOn", { date });
}
