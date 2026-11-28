import type { Print } from "../../api/prints";
import { listLinkOf, modelLinkOf } from "../../utils/importLinkDetection";

/** Links a model may have, as the backend's SITE_LINK_LIMIT. */
export const SITE_LINK_LIMIT = 20;

export type SiteLinkProblem = "several" | "list" | "notModel" | "source" | "exists" | "limit";

/** The backend's refusals, by the code it gives, as the problem the dialog says it with. */
export const SITE_LINK_ERROR_PROBLEMS: Record<string, SiteLinkProblem> = {
  NOT_A_MODEL_LINK: "notModel",
  SITE_LINK_IS_SOURCE: "source",
  SITE_LINK_EXISTS: "exists",
  SITE_LINK_LIMIT: "limit",
};

function isPage(url: string | null | undefined, page: { provider: string; externalId: string }): boolean {
  const model = url ? modelLinkOf(url) : null;
  return !!model && model.provider === page.provider && model.externalId === page.externalId;
}

/** Why a link can't be added to the model, or null when it can: one model's page on a site Thingport knows, that isn't
 *  the model's source or one of its links already. The site may be one an admin turned off: nothing is read from it. */
export function siteLinkProblem(link: string, print: Pick<Print, "source_url" | "site_links">): SiteLinkProblem | null {
  const url = link.trim();
  if (/\s/.test(url)) return "several";
  if (listLinkOf(url)) return "list";
  const page = modelLinkOf(url);
  if (!page) return "notModel";
  if (isPage(print.source_url, page)) return "source";
  const links = print.site_links ?? [];
  if (links.some((existing) => isPage(existing.url, page))) return "exists";
  if (links.length >= SITE_LINK_LIMIT) return "limit";
  return null;
}
