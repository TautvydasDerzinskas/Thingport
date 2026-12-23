import crypto from "node:crypto";
import type { Prisma, ShareLink } from "@prisma/client";
import { prisma } from "../db";
import type { PlateOut, PreviewImageOut, PrintOut } from "../dto";
import type { LicenseOut } from "./licenseService";
import { HttpError } from "../utils/fileUtils";
import { avatarUrlOf } from "./avatarService";
import { printOutById, printOutsByIds } from "./printLoader";
import { getPreviewMode, getPublicUrl, getShareLinkSettings } from "./settingsService";

// Share links: an address, /s/<token>, that opens one model to anyone who has it, signed in or not. What it opens is
// read through routes/sharedPages.ts alone, which knows the link and nothing of the viewer. While an admin has share
// links off none of them opens, and their owners' lists are gone; the links are kept for when they're back on.

/** How long a link can last, in days; null never expires. */
export const SHARE_LINK_DAYS = [7, 30] as const;
const DEFAULT_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const expiryIn = (days: number | null) => (days === null ? null : new Date(Date.now() + days * DAY_MS));
const isExpired = (link: Pick<ShareLink, "expiresAt">) => link.expiresAt !== null && link.expiresAt <= new Date();

/** Every way a link can fail to open looks the same, so nobody can tell which ones exist. */
export const linkGone = () => new HttpError(404, "This link doesn't work any more", "share_link_gone");

export type ShareLinkOut = {
  id: string;
  /** Whole when the instance's public address is set, else from its root ("/s/..."), for the page to complete. */
  url: string;
  allow_download: boolean;
  expires_at: string | null;
  expired: boolean;
  opens: number;
  last_opened_at: string | null;
  created_at: string;
  model: {
    id: string;
    title: string;
    thumb_url: string | null;
    /** Its licence says its files may not be passed on: worth a warning, never a refusal. */
    sharing_forbidden: boolean;
  };
  /** On an admin's list of everyone's. */
  owner?: { id: string; display_name: string; avatar_url: string };
};

/** False too for a model whose licence isn't known: nothing says it's forbidden. */
const forbidsSharing = (license: LicenseOut | null) => license !== null && !license.allows.includes("share");

function linkOut(link: ShareLink, model: PrintOut, publicUrl: string): ShareLinkOut {
  return {
    id: link.id,
    url: `${publicUrl.replace(/\/+$/, "")}/s/${link.token}`,
    allow_download: link.allowDownload,
    expires_at: link.expiresAt?.toISOString() ?? null,
    expired: isExpired(link),
    opens: link.opens,
    last_opened_at: link.lastOpenedAt?.toISOString() ?? null,
    created_at: link.createdAt.toISOString(),
    model: {
      id: model.id,
      title: model.title || model.name,
      thumb_url: model.thumb_url,
      sharing_forbidden: forbidsSharing(model.license),
    },
  };
}

async function oneLinkOut(link: ShareLink): Promise<ShareLinkOut> {
  const [model, publicUrl] = await Promise.all([printOutById(link.userId, link.printId), getPublicUrl()]);
  return linkOut(link, model, publicUrl);
}

/** The user's links, newest first. */
export async function listShareLinks(userId: string): Promise<ShareLinkOut[]> {
  const [links, publicUrl] = await Promise.all([
    prisma.shareLink.findMany({ where: { userId }, orderBy: { createdAt: "desc" } }),
    getPublicUrl(),
  ]);
  const models = await printOutsByIds(
    userId,
    links.map((link) => link.printId),
  );
  return links.flatMap((link) => {
    const model = models.get(link.printId);
    return model ? [linkOut(link, model, publicUrl)] : [];
  });
}

/** Everyone's, for an admin. Its models are read whoever they're of: an admin can delete a link, and has to know what
 *  it opens. */
export async function listAllShareLinks(): Promise<ShareLinkOut[]> {
  const [links, publicUrl] = await Promise.all([
    prisma.shareLink.findMany({
      orderBy: { createdAt: "desc" },
      include: { user: { select: { id: true, displayName: true, email: true, avatarUrl: true, avatarStyle: true } } },
    }),
    getPublicUrl(),
  ]);
  const models = await printOutsByIds(
    "",
    links.map((link) => link.printId),
    { shareLink: { isNot: null } },
  );
  return links.flatMap((link) => {
    const model = models.get(link.printId);
    if (!model) return [];
    const owner = { id: link.user.id, display_name: link.user.displayName, avatar_url: avatarUrlOf(link.user) };
    const out = linkOut(link, model, publicUrl);
    // By way of the link: someone else's model has no picture an admin may ask for.
    const thumb_url = out.model.thumb_url && `/s/${link.token}${out.model.thumb_url}`;
    return [{ ...out, model: { ...out.model, thumb_url }, owner }];
  });
}

/** The model's link, made when it has none: for one of the user's own models, never one shared with them or a tool's.
 *  `created` says which. */
export async function ensureShareLink(
  userId: string,
  printId: string,
): Promise<{ link: ShareLinkOut; created: boolean }> {
  const print = await prisma.print.findFirst({
    where: { id: printId, userId, toolId: null },
    select: { id: true, shareLink: true },
  });
  if (!print) throw new HttpError(404, "Print not found");
  if (print.shareLink) return { link: await oneLinkOut(print.shareLink), created: false };
  const token = crypto.randomBytes(16).toString("base64url");
  // Two asks at once: the second finds the first one's.
  const { count } = await prisma.shareLink.createMany({
    data: [{ token, userId, printId, expiresAt: expiryIn(DEFAULT_DAYS) }],
    skipDuplicates: true,
  });
  const link = await prisma.shareLink.findUnique({ where: { printId } });
  if (!link) throw new HttpError(404, "Print not found");
  return { link: await oneLinkOut(link), created: count === 1 };
}

export type ShareLinkPatch = { allow_download?: boolean; expires_in_days?: (typeof SHARE_LINK_DAYS)[number] | null };

/** Changes the user's own link. A new expiry counts from now, so an expired link works again. */
export async function updateShareLink(userId: string, id: string, patch: ShareLinkPatch): Promise<ShareLinkOut> {
  const { count } = await prisma.shareLink.updateMany({
    where: { id, userId },
    data: {
      ...(patch.allow_download !== undefined && { allowDownload: patch.allow_download }),
      ...(patch.expires_in_days !== undefined && { expiresAt: expiryIn(patch.expires_in_days) }),
    },
  });
  const link = count ? await prisma.shareLink.findUnique({ where: { id } }) : null;
  if (!link) throw new HttpError(404, "Share link not found", "share_link_not_found");
  return oneLinkOut(link);
}

/** Deletes a link: the user's own, or for an admin anyone's. Its address never works again. */
export async function deleteShareLink(
  userId: string,
  id: string,
  isAdmin: boolean,
): Promise<ShareLink & { name: string }> {
  const link = await prisma.shareLink.findFirst({
    where: { id, ...(isAdmin ? {} : { userId }) },
    include: { print: { select: { title: true, name: true } } },
  });
  if (!link) throw new HttpError(404, "Share link not found", "share_link_not_found");
  await prisma.shareLink.deleteMany({ where: { id } });
  const { print, ...deleted } = link;
  return { ...deleted, name: print.title || print.name };
}

/** The link an address names, while it works. Read again for each request, so deleting it, or turning share links off,
 *  stops the next one. */
export async function openShareLink(token: string): Promise<ShareLink> {
  if (!/^[\w-]{22}$/.test(token) || !(await getShareLinkSettings()).enabled) throw linkGone();
  const link = await prisma.shareLink.findUnique({ where: { token } });
  if (!link || isExpired(link)) throw linkGone();
  return link;
}

/** Which models a link opens. */
export const sharedByLink = (link: ShareLink): Prisma.PrintWhereInput => ({ id: link.printId, userId: link.userId });

type SharedFileOut = { id: string; filename: string; folder: string | null; size: number; url: string };

/** What a link's page shows. Picked field by field: whatever is added to PrintOut stays off it until it's added here. */
export type SharedModelOut = {
  allow_download: boolean;
  shared_by: { id: string; display_name: string; avatar_url: string };
  model: {
    title: string;
    notes: string | null;
    /** Who designed it, and its page on the site it came from: what most licences ask to be named. */
    creator: string | null;
    source_url: string | null;
    source_provider: string | null;
    tags: string[];
    license: LicenseOut | null;
    preview_images: PreviewImageOut[];
    render_url: string | null;
    plates: PlateOut[];
    /** The files beside its plates that are there: the prepared print, then the supporting ones. */
    files: SharedFileOut[];
    total_size: number;
  };
};

export async function sharedModelOut(link: ShareLink): Promise<SharedModelOut> {
  const [model, user] = await Promise.all([
    printOutById(link.userId, link.printId).catch((err: unknown) => {
      if (err instanceof HttpError && err.status === 404) throw linkGone();
      throw err;
    }),
    prisma.user.findUnique({ where: { id: link.userId } }),
  ]);
  if (!user) throw linkGone();
  // With the server's previews off, a browser draws a 3MF from the file itself, which a link for viewing doesn't send.
  const only3mfFile = !link.allowDownload && (await getPreviewMode()) === "disabled";
  // A preview that was made before has a version in its address.
  const noPreview = (plate: PlateOut) =>
    only3mfFile && !plate.preview_glb_url?.includes("?v=") && /\.3mf$/i.test(plate.filename);
  // The same paths as the app's own, under the link's.
  const at = <T extends string | null>(url: T): T => (url === null ? url : `/s/${link.token}${url}`) as T;
  const prepared = model.prepared_print;
  const files = [
    ...(prepared?.id && prepared.filename
      ? [{ id: prepared.id, filename: prepared.filename, folder: prepared.folder ?? null, size: prepared.size ?? 0 }]
      : []),
    ...(model.supporting_files ?? []).filter((file) => !file.missing),
  ];
  return {
    allow_download: link.allowDownload,
    shared_by: { id: user.id, display_name: user.displayName, avatar_url: avatarUrlOf(user) },
    model: {
      title: model.title || model.name,
      notes: model.notes,
      creator: model.author?.name || model.author?.handle || model.creator,
      source_url: model.source_url,
      source_provider: model.source_provider,
      tags: model.tags,
      license: model.license,
      preview_images: model.preview_images.map((image) => ({ ...image, url: at(image.url) })),
      render_url: at(model.render_url),
      plates: model.plates.map(({ profile: _profile, ...plate }) => ({
        ...plate,
        caps: noPreview(plate) ? { ...plate.caps, preview3d: false } : plate.caps,
        url: at(`/plate/${plate.id}/file/${encodeURIComponent(plate.filename)}`),
        thumb_url: at(plate.thumb_url),
        preview_glb_url: at(plate.preview_glb_url),
        render_url: at(plate.render_url),
      })),
      files: files.map(({ id, filename, folder, size }) => ({
        id,
        filename,
        folder,
        size,
        url: at(`/files/${id}`),
      })),
      total_size: model.total_size,
    },
  };
}

/** Counts one opening of a link's page. */
export async function countOpen(link: ShareLink): Promise<void> {
  await prisma.shareLink.updateMany({
    where: { id: link.id },
    data: { opens: { increment: 1 }, lastOpenedAt: new Date() },
  });
}
