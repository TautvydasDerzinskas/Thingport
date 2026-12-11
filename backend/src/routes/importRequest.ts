// What every import route takes, the shared ones and providers' own (providers/routes.ts).

import { z } from "zod";
import { MAX_SIGNED_FILES } from "../config";
import { assertUrlProviderEnabled } from "../services/providerSettingsService";
import { normalizeImportUrl } from "../utils/urlUtils";

/** MakerOnline's files as Grab signed them; `extra` marks one of the model's extras, signed only where the import keeps
 *  them (Q11). */
export const resolvedFilesSchema = z
  .array(
    z.object({
      url: z.string().url(),
      name: z.string().max(500),
      profile_id: z.string().nullable().optional(),
      extra: z.boolean().optional(),
    }),
  )
  .max(MAX_SIGNED_FILES);

export const importRequestSchema = z.object({
  url: z.string(),
  title: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  tags: z.array(z.string()).default([]),
  category_id: z.string().nullable().optional(),
  filename: z.string().nullable().optional(),
  makerworld_cookie: z.string().nullable().optional(),
  // Resolved by the extension in the page itself. Skips the backend's own resolution, which is
  // what trips MakerWorld's CAPTCHA.
  resolved_download_url: z.string().nullable().optional(),
  resolved_instance_id: z.string().nullable().optional(),
  // MakerOnline's files, their links signed by Thingport Grab on the site's own page.
  resolved_files: resolvedFilesSchema.nullable().optional(),
  makerworld_design: z.record(z.unknown()).nullable().optional(),
  // A Thingiverse Thing Thingport Grab read in the user's tab, where the API won't show it to the instance (NSFW).
  thingiverse_thing: z.record(z.unknown()).nullable().optional(),
  // False for each model of a run the client drives itself; the run sends one summary at the end.
  notify: z.boolean().optional(),
  // The import's "Include supporting files" switch: false keeps none of a site's other files. Absent, the admin's
  // limit decides, as it caps them either way (Q11).
  include_supporting_files: z.boolean().optional(),
});

// What a link signed by its host carries, which expires while it waits.
const SIGNED_QUERY_KEY = /^(x-amz-|x-goog-|signature$|expires$)/i;

function isSignedLink(raw: string): boolean {
  try {
    const link = raw.trim();
    const { searchParams } = new URL(link.includes("://") ? link : `https://${link}`);
    return [...searchParams.keys()].some((key) => SIGNED_QUERY_KEY.test(key));
  } catch {
    // The route's own check turns away what isn't a link.
    return false;
  }
}

/** Whether a request can't wait in the line, even one that asked to: it brought what isn't kept or won't last (a
 *  session, what the page resolved, a signed link), or its client is driving its own run. Ask it of the request as it
 *  came: with the stored sign-in merged in, nearly every MakerWorld import would look like this. */
export function mustRunNow(
  body: Omit<Partial<z.infer<typeof importRequestSchema>>, "url"> & { url?: string; urls?: string[] },
): boolean {
  return (
    Boolean(body.makerworld_cookie?.trim()) ||
    Boolean(body.resolved_download_url || body.resolved_instance_id || body.resolved_files?.length) ||
    Boolean(body.makerworld_design || body.thingiverse_thing) ||
    body.notify === false ||
    [body.url ?? "", ...(body.urls ?? [])].some(isSignedLink)
  );
}

/** What any import job keeps of its request, whatever else it needs of its own. */
export type StoredRequest = Pick<
  z.infer<typeof importRequestSchema>,
  "title" | "notes" | "category_id" | "filename" | "include_supporting_files"
> & {
  tags?: string[];
};

/** The part of a request a job stores, to run from later, by whitelist: never the cookie, a captcha answer or anything
 *  resolved in the browser. The sign-in is read again when the job runs. */
export function storedImportBody(body: StoredRequest) {
  return {
    title: body.title ?? null,
    filename: body.filename ?? null,
    notes: body.notes ?? null,
    tags: body.tags ?? [],
    category_id: body.category_id ?? null,
    // Only a choice made: a job without one gets the admin's limit as it is when it runs.
    ...(typeof body.include_supporting_files === "boolean"
      ? { include_supporting_files: body.include_supporting_files }
      : {}),
  };
}

/** The link, normalized, unless it's from a provider an admin has turned off. */
export async function enabledImportUrl(raw: string): Promise<string> {
  const url = await normalizeImportUrl(raw);
  await assertUrlProviderEnabled(url);
  return url;
}
