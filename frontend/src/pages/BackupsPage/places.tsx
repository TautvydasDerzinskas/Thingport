import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Tooltip from "@mui/material/Tooltip";
import CloudOutlinedIcon from "@mui/icons-material/CloudOutlined";
import DnsOutlinedIcon from "@mui/icons-material/DnsOutlined";
import type { Backup, BackupPlace, PlaceFields, PlaceService } from "../../api/backups";
import { k } from "./parts";

export const PLACE_SERVICES: PlaceService[] = ["aws", "r2", "b2", "other"];

/** The services' own names, which no language changes; null for any other. */
export const SERVICE_NAMES: Record<PlaceService, string | null> = {
  aws: "Amazon S3",
  r2: "Cloudflare R2",
  b2: "Backblaze B2",
  other: null,
};

export const placeName = (t: TFunction, place: Pick<BackupPlace, "service">): string =>
  SERVICE_NAMES[place.service] ?? t(k("places.bucket"));

/** Where in the service it is: the bucket, its folder, and the server's address where that isn't the service's own. */
export function placeDetail(place: BackupPlace): string {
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
          <CloudOutlinedIcon key={place.id} titleAccess={placeName(t, place)} />
        ))}
      </Box>
    </Tooltip>
  );
}
