import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import type { SvgIconProps } from "@mui/material/SvgIcon";
import Tooltip from "@mui/material/Tooltip";
import CloudOutlinedIcon from "@mui/icons-material/CloudOutlined";
import DnsOutlinedIcon from "@mui/icons-material/DnsOutlined";
import AddToDriveIcon from "@mui/icons-material/AddToDrive";
import type {
  backupsApi,
  Backup,
  BackupPlace,
  BackupSettings,
  DriveClient,
  PlaceFields,
  PlaceService,
} from "../../api/backups";
import { k } from "./parts";

export const PLACE_SERVICES: PlaceService[] = ["aws", "r2", "b2", "other"];

/** The services' own names, which no language changes; null for any other. */
export const SERVICE_NAMES: Record<PlaceService, string | null> = {
  aws: "Amazon S3",
  r2: "Cloudflare R2",
  b2: "Backblaze B2",
  other: null,
};

export const DRIVE_NAME = "Google Drive";

export const placeName = (t: TFunction, place: BackupPlace): string =>
  place.kind === "drive" ? DRIVE_NAME : (SERVICE_NAMES[place.service] ?? t(k("places.bucket")));

export function PlaceIcon({ place, ...props }: { place: BackupPlace } & SvgIconProps) {
  const Icon = place.kind === "drive" ? AddToDriveIcon : CloudOutlinedIcon;
  return <Icon {...props} />;
}

/** Where in the service it is: the bucket, its folder, and the server's address where that isn't the service's own. */
export function placeDetail(place: BackupPlace): string {
  if (place.kind === "drive") return [place.folder, place.email].filter(Boolean).join(" · ");
  const at = [place.bucket, place.folder].filter(Boolean).join("/");
  return place.service === "other" ? `${at} · ${place.address.replace(/^https?:\/\//, "")}` : at;
}

export const emptyPlace = (): PlaceFields => ({
  kind: "s3",
  service: "aws",
  address: "",
  region: "",
  bucket: "",
  folder: "thingport",
  access_key: "",
  secret_key: "",
});

/** Whether everything the form needs is there; `saved` when it's a place there is, whose secret key may stay. */
export function placeReady(fields: PlaceFields, password: string | null, saved: boolean): boolean {
  const { service, address, region, bucket, access_key: accessKey, secret_key: secretKey } = fields;
  return Boolean(
    (service === "aws" ? region.trim() : address.trim()) &&
    bucket.trim() &&
    accessKey.trim() &&
    (saved || secretKey.trim()) &&
    (password === null || password.length >= 8),
  );
}

/** The client in the file Google gives to download: null when it's no such file, "web" when it's of another kind,
 *  which can't be signed in to from a home network. */
export function readClientFile(text: string): (DriveClient & { project: string | null }) | "web" | null {
  let file: { installed?: Record<string, unknown>; web?: unknown } | null;
  try {
    file = JSON.parse(text) as typeof file;
  } catch {
    return null;
  }
  if (file?.web) return "web";
  const { client_id: id, client_secret: secret, project_id: project } = file?.installed ?? {};
  if (typeof id !== "string" || typeof secret !== "string") return null;
  return { client_id: id, client_secret: secret, project: typeof project === "string" ? project : null };
}

export const GOOGLE_SETUP = "https://console.cloud.google.com/auth/overview/personal";

/** Google's page to turn Drive on, for the client's own project: its ID starts with the project's number. */
export function enableDriveUrl(clientId: string, project: string | null): string {
  const url = new URL("https://console.cloud.google.com/apis/library/drive.googleapis.com");
  const of = project ?? /^(\d+)-/.exec(clientId.trim())?.[1];
  if (of) url.searchParams.set("project", of);
  return url.toString();
}

/** Saves the settings between the switches: a place turned on deletes what's past the number kept at once, so it's to
 *  know the new one, and one turned off mustn't go by it. Backups stop staying on the server last, as they need a place
 *  that's on, and each that's on has to have them before they go from here. */
export async function saveAround(
  places: readonly BackupPlace[],
  switched: Readonly<Record<string, boolean>>,
  settings: BackupSettings,
  {
    switchPlace,
    saveSettings,
  }: Pick<typeof backupsApi, "saveSettings"> & {
    switchPlace: (id: string, on: boolean) => Promise<unknown>;
  },
): Promise<BackupSettings> {
  const turned = (on: boolean) => places.filter(({ id, enabled }) => switched[id] === on && enabled !== on);
  for (const { id } of turned(false)) await switchPlace(id, false);
  const later = turned(true).length > 0 && !settings.keep_here;
  const saved = await saveSettings(later ? { ...settings, keep_here: true } : settings);
  for (const { id } of turned(true)) await switchPlace(id, true);
  return later ? saveSettings(settings) : saved;
}

/** Icons for where a backup is: this server, and each place that has it. */
export function WhereIcons({ backup, places }: { backup: Backup; places: BackupPlace[] }) {
  const { t } = useTranslation("app");
  if (!places.length) return null;
  const here = places.filter((place) => backup.places.includes(place.id));
  const names = [...(backup.on_server ? [t(k("places.server"))] : []), ...here.map((place) => placeName(t, place))];
  const label = t(k("places.in"), { places: names.join(", ") });
  return (
    <Tooltip title={label}>
      <Box sx={{ display: "flex", gap: 0.5, color: "text.secondary", "& svg": { fontSize: 18 } }}>
        {backup.on_server && <DnsOutlinedIcon titleAccess={t(k("places.server"))} />}
        {here.map((place) => (
          <PlaceIcon key={place.id} place={place} titleAccess={placeName(t, place)} />
        ))}
      </Box>
    </Tooltip>
  );
}
