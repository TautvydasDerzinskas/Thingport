import { Prisma, type PrintSiteLink } from "@prisma/client";
import { prisma } from "../db";
import { modelUrl, parseModelUrl, type ProviderId } from "../providers/index.generated";
import { HttpError } from "../utils/fileUtils";
import { createLog } from "./auditLog";
import { assertNotToolModel } from "./printEditService";

// A model's pages on other sites, beside the source it was imported from. A link is only recorded: nothing is fetched
// to add one, so it works offline, and the page's details stay there (linking a source is what brings those).

/** Links a model may have, past which another is refused. */
export const SITE_LINK_LIMIT = 20;

/** Who added it: the model's owner, or Thingport when it published the model there. */
export type SiteLinkAddedBy = "owner" | "publish";

export type SiteLinkOut = {
  id: string;
  provider: string;
  url: string;
  added_by: SiteLinkAddedBy;
  created_at: string;
};

export function siteLinkOut(link: PrintSiteLink): SiteLinkOut {
  return {
    id: link.id,
    provider: link.provider,
    url: link.url,
    added_by: link.addedBy === "publish" ? "publish" : "owner",
    created_at: link.createdAt.toISOString(),
  };
}

/** The model a link is the page of, read from the link alone. Its id is as the link names it: a provider whose links
 *  can name a model by an alias asks its site for the kept one, which a link that works offline can't. */
export function siteModelOf(raw: string): { provider: ProviderId; externalId: string; url: string } {
  let value = raw.trim();
  if (!value) throw new HttpError(400, "A link is required");
  if (!value.includes("://")) value = `https://${value}`;
  let protocol: string;
  try {
    protocol = new URL(value).protocol;
  } catch {
    throw new HttpError(400, "That isn't a link");
  }
  const model = protocol === "http:" || protocol === "https:" ? parseModelUrl(value) : null;
  if (!model) throw new HttpError(400, "That isn't a link to a model on a site Thingport knows", "NOT_A_MODEL_LINK");
  return {
    provider: model.provider,
    externalId: model.externalId,
    url: modelUrl(model.provider, model.externalId) ?? value,
  };
}

export async function siteLinksOf(printId: string): Promise<SiteLinkOut[]> {
  const links = await prisma.printSiteLink.findMany({
    where: { printId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return links.map(siteLinkOut);
}

/** Adds the page at `rawUrl` to the user's model. */
export async function addSiteLink(
  userId: string,
  printId: string,
  rawUrl: string,
  addedBy: SiteLinkAddedBy = "owner",
): Promise<SiteLinkOut> {
  const print = await prisma.print.findFirst({
    where: { id: printId, userId },
    select: { id: true, name: true, title: true, toolId: true, sourceProvider: true, sourceExternalId: true },
  });
  if (!print) throw new HttpError(404, "Print not found");
  assertNotToolModel(print);
  const site = siteModelOf(rawUrl);
  if (print.sourceProvider === site.provider && print.sourceExternalId === site.externalId) {
    throw new HttpError(409, "That's the page this model was imported from", "SITE_LINK_IS_SOURCE");
  }
  if ((await prisma.printSiteLink.count({ where: { printId } })) >= SITE_LINK_LIMIT) {
    throw new HttpError(409, `A model can have up to ${SITE_LINK_LIMIT} links`, "SITE_LINK_LIMIT");
  }
  let link: PrintSiteLink;
  try {
    link = await prisma.printSiteLink.create({
      data: { printId, provider: site.provider, externalId: site.externalId, url: site.url, addedBy },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(409, "This model already has that link", "SITE_LINK_EXISTS");
    }
    throw err;
  }
  void createLog({
    userId,
    action: "site_link_added",
    targetId: print.id,
    details: { name: print.name, url: site.url },
  });
  return siteLinkOut(link);
}

export async function removeSiteLink(userId: string, printId: string, linkId: string): Promise<void> {
  const link = await prisma.printSiteLink.findFirst({
    where: { id: linkId, printId, print: { userId } },
    include: { print: { select: { name: true, title: true, toolId: true } } },
  });
  if (!link) throw new HttpError(404, "Link not found");
  assertNotToolModel(link.print);
  await prisma.printSiteLink.deleteMany({ where: { id: link.id } });
  void createLog({
    userId,
    action: "site_link_removed",
    targetId: printId,
    details: { name: link.print.name, url: link.url },
  });
}
