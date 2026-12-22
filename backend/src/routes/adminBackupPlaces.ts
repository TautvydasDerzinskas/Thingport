import { Router } from "express";
import { z } from "zod";
import { createLog } from "../services/auditLog";
import { noteBackupChange } from "../services/backup/busy";
import { type DriveConfig, emailOf, openFolder } from "../services/backup/drive";
import { beginSignIn, type DriveSignIn, endSignIn } from "../services/backup/driveSignIn";
import { keepHereWithoutPlaces } from "../services/backup/settings";
import { copyNow, pauseCopies } from "../services/backup/copies";
import {
  type BackupPlace,
  changePlace,
  connectPlace,
  forgetPlace,
  asAnswer,
  CONNECT_MS,
  type PlaceTarget,
  readPlaces,
  reconnectPlace,
  S3_SERVICES,
  takePlace,
} from "../services/backup/places";
import { asyncHandler } from "../utils/asyncHandler";
import { HttpError } from "../utils/fileUtils";
import { parseBody } from "../utils/validate";

// The places backups are copied to: mounted by adminBackups.ts, so for admins only. A place's secret key and what
// encrypts it are never sent back.
const router = Router();

export const placeOut = (place: BackupPlace) => ({
  id: place.id,
  kind: place.kind,
  ...(place.kind === "s3"
    ? {
        service: place.service,
        address: place.s3.endpoint,
        region: place.s3.region,
        bucket: place.s3.bucket,
        folder: place.s3.folder,
        access_key: place.s3.accessKey,
      }
    : {
        folder: place.drive.folder,
        folder_id: place.drive.folderId,
        email: place.drive.email,
        client_id: place.drive.clientId,
      }),
  encrypted: place.key !== null,
  enabled: place.enabled,
  backups: place.backups.length,
  error: place.error && { code: place.error.code, message: place.error.message, at: place.error.at },
  stopped: place.stopped,
});

const s3Fields = z.object({
  kind: z.literal("s3"),
  service: z.enum(S3_SERVICES),
  /** Not asked for Amazon, whose address goes by the region. http:// is for one on the home network. */
  address: z.string().trim().max(500).default(""),
  region: z
    .string()
    .trim()
    .max(64)
    .regex(/^[A-Za-z0-9-]*$/)
    .default(""),
  bucket: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,254}$/),
  folder: z
    .string()
    .trim()
    .max(200)
    .transform((folder) => folder.replace(/^\/+|\/+$/g, ""))
    .refine((folder) => /^([A-Za-z0-9_-][A-Za-z0-9._-]*(\/|$))*$/.test(folder)),
  access_key: z.string().trim().min(1).max(200),
  secret_key: z.string().trim().max(500).default(""),
});

/** The bucket's address and region, as each service has them. */
export function s3Address(given: Pick<z.infer<typeof s3Fields>, "service" | "address" | "region">): {
  endpoint: string;
  region: string;
} {
  if (given.service === "aws") {
    const region = given.region || "us-east-1";
    return { endpoint: `https://s3.${region}.amazonaws.com${region.startsWith("cn-") ? ".cn" : ""}`, region };
  }
  // Pasted without its scheme, as Backblaze shows it.
  const text = /^https?:\/\//i.test(given.address) ? given.address : `https://${given.address}`;
  const url = URL.canParse(text) ? new URL(text) : null;
  if (!url?.hostname || !given.address || url.username || url.search || url.hash) {
    throw new HttpError(400, "Not an address.", "place_address");
  }
  const endpoint = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  if (given.service === "r2") return { endpoint, region: "auto" };
  const named = given.service === "b2" ? /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/i.exec(url.hostname)?.[1] : undefined;
  return { endpoint, region: given.region || named || "us-east-1" };
}

function inputOf(fields: z.infer<typeof s3Fields>, secretKey: string): PlaceTarget {
  const { kind, service, bucket, folder, access_key: accessKey } = fields;
  return { kind, service, s3: { ...s3Address(fields), bucket, folder, accessKey, secretKey } };
}

async function find(id: string): Promise<BackupPlace> {
  const place = (await readPlaces()).find((one) => one.id === id);
  if (!place) throw new HttpError(404, "No such place");
  return place;
}

const nameOf = (place: PlaceTarget) =>
  place.kind === "s3"
    ? { bucket: place.s3.bucket, address: place.s3.endpoint }
    : { drive: place.drive.email ?? "Google Drive", folder: place.drive.folder };

/** Google Drive: `address` is the one the sign-in ended at (driveSignIn.ts). */
const driveFields = z.object({
  kind: z.literal("drive"),
  sign_in: z.string().uuid(),
  address: z.string().trim().min(1).max(4000),
  folder: z.string().trim().min(1).max(100).default("Thingport backups"),
});

/** Ends the sign-in, and finds the folder in the Drive it's for; a place there is (`saved`) keeps its own. */
async function driveOf(body: unknown, saved?: DriveConfig): Promise<PlaceTarget> {
  const fields = parseBody(driveFields, body);
  const signal = AbortSignal.timeout(CONNECT_MS);
  try {
    const signIn = await endSignIn(fields.sign_in, fields.address, signal);
    const drive = saved
      ? { ...saved, ...signIn, email: await emailOf(signIn, signal) }
      : await openFolder(signIn, fields.folder, signal);
    return { kind: "drive", drive };
  } catch (err) {
    return asAnswer(err);
  }
}

/** With nowhere else to go backups stay on this server, and go on doing so when a place is added later. */
async function settleKeepHere(): Promise<void> {
  if (!(await readPlaces()).some((place) => place.enabled)) await keepHereWithoutPlaces();
}

const isDrive = (body: unknown) => (body as { kind?: unknown } | undefined)?.kind === "drive";

/** Begins a sign-in to Google with the client given, or the one `place` has. Its secret isn't sent back. */
router.post(
  "/drive/sign-in",
  asyncHandler(async (req, res) => {
    const text = z.string().trim().max(500);
    const {
      client_id: clientId,
      client_secret: clientSecret,
      place: id,
    } = parseBody(
      z.object({ client_id: text.default(""), client_secret: text.default(""), place: z.string().max(100).optional() }),
      req.body,
    );
    if (clientId) {
      if (!/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(clientId) || !clientSecret) {
        throw new HttpError(400, "Not a Google client's ID and secret.", "drive_project");
      }
      return void res.json(beginSignIn({ clientId, clientSecret }));
    }
    const place = await find(id ?? "");
    if (place.kind !== "drive") throw new HttpError(400, "Not a Google Drive.");
    const saved: DriveSignIn = place.drive;
    res.json(beginSignIn({ clientId: saved.clientId, clientSecret: saved.clientSecret }));
  }),
);

router.post(
  "/",
  asyncHandler(async (req, res) => {
    const { password, take_over: takeOver } = parseBody(
      z.object({
        password: z.string().min(8).max(500).nullable().default(null),
        take_over: z.boolean().default(false),
      }),
      req.body,
    );
    let target: PlaceTarget;
    if (isDrive(req.body)) target = await driveOf(req.body);
    else {
      const fields = parseBody(s3Fields.extend({ secret_key: z.string().trim().min(1).max(500) }), req.body);
      target = inputOf(fields, fields.secret_key);
    }
    const place = await connectPlace(target, { password, takeOver });
    noteBackupChange();
    void createLog({ userId: req.userId!, action: "backup_place_added", details: nameOf(place) });
    await copyNow(place.id);
    res.status(201).json(placeOut(place));
  }),
);

router.put(
  "/:id",
  asyncHandler(async (req, res) => {
    const place = await find(req.params.id);
    if (isDrive(req.body) !== (place.kind === "drive")) throw new HttpError(400, "Another kind of place.");
    let input: PlaceTarget;
    if (place.kind === "drive") input = await driveOf(req.body, place.drive);
    else {
      const fields = parseBody(s3Fields, req.body);
      input = inputOf(fields, fields.secret_key || place.s3.secretKey);
    }
    const resume = await pauseCopies();
    try {
      await reconnectPlace(place, input);
    } finally {
      resume();
    }
    noteBackupChange();
    void createLog({ userId: req.userId!, action: "backup_place_changed", details: nameOf(input) });
    await copyNow(place.id);
    res.json(placeOut(await find(place.id)));
  }),
);

router.put(
  "/:id/enabled",
  asyncHandler(async (req, res) => {
    const { enabled } = parseBody(z.object({ enabled: z.boolean() }), req.body);
    const place = await find(req.params.id);
    if (place.enabled !== enabled) {
      const resume = await pauseCopies();
      try {
        await changePlace(place.id, () => ({ enabled, stopped: false, error: enabled ? place.error : null }));
        await settleKeepHere();
      } finally {
        resume();
      }
      noteBackupChange();
      void createLog({ userId: req.userId!, action: "backup_place_changed", details: { ...nameOf(place), enabled } });
      if (enabled) await copyNow(place.id);
    }
    res.json(placeOut(await find(place.id)));
  }),
);

/** Tries again now, where it failed or was stopped; `take_over` also when another instance copies there by now. */
router.post(
  "/:id/copy",
  asyncHandler(async (req, res) => {
    const { take_over: takeOver } = parseBody(z.object({ take_over: z.boolean().default(false) }), req.body ?? {});
    const place = await find(req.params.id);
    if (takeOver) await takePlace(place);
    await copyNow(place.id);
    res.status(204).end();
  }),
);

router.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const place = await find(req.params.id);
    const resume = await pauseCopies();
    try {
      await forgetPlace(place);
      await settleKeepHere();
    } finally {
      resume();
    }
    noteBackupChange();
    void createLog({ userId: req.userId!, action: "backup_place_removed", details: nameOf(place) });
    res.status(204).end();
  }),
);

export default router;
