import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../auth";
import { asyncHandler } from "../utils/asyncHandler";
import { HttpError } from "../utils/fileUtils";
import { parseBody } from "../utils/validate";
import { FIRST_NEW_YEAR } from "../services/achievementCatalog";
import { safeTimeZone } from "../services/activityService";
import { claimNewYear, greetingYear, newYearSummary, type NewYearSummary } from "../services/newYearService";

// The New Year greeting (services/newYearService.ts).

const router = Router();
router.use(requireAuth);

const zone = z.object({ tz: z.string().max(64).optional() });

function out({ topDownload, ...summary }: NewYearSummary) {
  return {
    ...summary,
    top_download: topDownload && {
      id: topDownload.model.id,
      name: topDownload.model.name,
      thumb_url: topDownload.model.thumbUrl,
      photo_url: topDownload.model.photoUrl,
      render_url: topDownload.model.renderUrl,
      downloads: topDownload.downloads,
    },
  };
}

/** Asked once on a visit in January: `greeting` is what to show, or null when it isn't January for them or they've
 *  been greeted this year. Asking is what greets them, so it's never given twice. */
router.post(
  "/me/new-year",
  asyncHandler(async (req, res) => {
    const tz = safeTimeZone(parseBody(zone, req.body).tz);
    const year = greetingYear(tz);
    if (!year || !(await claimNewYear(req.userId!, year))) return void res.json({ greeting: null });
    res.json({ greeting: out(await newYearSummary(req.userId!, year, tz)) });
  }),
);

/** The same again, for the notification that reopens it. */
router.get(
  "/me/new-year/:year",
  asyncHandler(async (req, res) => {
    const year = Number(req.params.year);
    if (!/^\d{4}$/.test(req.params.year) || year < FIRST_NEW_YEAR || year > new Date().getUTCFullYear() + 1)
      throw new HttpError(404, "No greeting for that year", "no_such_year");
    res.json(out(await newYearSummary(req.userId!, year, safeTimeZone(parseBody(zone, req.query).tz))));
  }),
);

export default router;
