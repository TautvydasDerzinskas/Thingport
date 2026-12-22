import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import ButtonBase from "@mui/material/ButtonBase";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import AddToDriveIcon from "@mui/icons-material/AddToDrive";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import CloudOutlinedIcon from "@mui/icons-material/CloudOutlined";
import type { BackupPlace } from "../../api/backups";
import DriveDialog from "./DriveDialog";
import { IconTile, k } from "./parts";
import PlaceDialog from "./PlaceDialog";
import { DRIVE_NAME } from "./places";

type Props = {
  /** The place to change; a new one without, whose kind is asked first. */
  place: BackupPlace | null;
  onSaved: (place: BackupPlace) => void;
  onClose: () => void;
  onUnauthorized?: () => void;
};

/** Adds a place to save backups to, or changes one. */
export default function AddPlaceDialog({ place, ...rest }: Props) {
  const { t } = useTranslation(["app", "common"]);
  const [kind, setKind] = React.useState<BackupPlace["kind"] | null>(place?.kind ?? null);
  const onBack = place ? undefined : () => setKind(null);
  if (kind === "drive") return <DriveDialog place={place?.kind === "drive" ? place : null} onBack={onBack} {...rest} />;
  if (kind === "s3") return <PlaceDialog place={place?.kind === "s3" ? place : null} onBack={onBack} {...rest} />;

  const choices = [
    { value: "drive", icon: <AddToDriveIcon />, title: DRIVE_NAME, text: t(k("places.driveText")) },
    { value: "s3", icon: <CloudOutlinedIcon />, title: t(k("places.bucket")), text: t(k("places.bucketText")) },
  ] as const;
  return (
    <Dialog open onClose={rest.onClose} fullWidth maxWidth="sm" aria-labelledby="backup-kind-title">
      <DialogTitle id="backup-kind-title">{t(k("places.kindTitle"))}</DialogTitle>
      <DialogContent>
        <Stack spacing={1.5}>
          {choices.map(({ value, icon, title, text }) => (
            <ButtonBase
              key={value}
              onClick={() => setKind(value)}
              sx={{
                display: "flex",
                gap: 1.5,
                p: 1.5,
                textAlign: "left",
                border: 1,
                borderColor: "divider",
                borderRadius: 2,
                transition: "background-color 150ms",
                "&:hover, &.Mui-focusVisible": { bgcolor: "action.hover" },
                "&.Mui-focusVisible": { outline: 2, outlineColor: "primary.main" },
              }}
            >
              <IconTile icon={icon} />
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" fontWeight={600}>
                  {title}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {text}
                </Typography>
              </Box>
              <ChevronRightIcon color="action" aria-hidden />
            </ButtonBase>
          ))}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={rest.onClose}>{t("common:cancel")}</Button>
      </DialogActions>
    </Dialog>
  );
}
