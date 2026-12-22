import React from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Link from "@mui/material/Link";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import { type BackupPlace, backupsApi, type PlaceFields } from "../../api/backups";
import { UnauthorizedError } from "../../api/client";
import Segmented from "../../components/controls/Segmented";
import EncryptBox from "./EncryptBox";
import { BACKUP_GUIDE, errorText, k, requestCode } from "./parts";
import { emptyPlace, PLACE_SERVICES, placeReady, SERVICE_NAMES } from "./places";

export type S3Place = Extract<BackupPlace, { kind: "s3" }>;

type Props = {
  /** The place to change; a new one without. */
  place: S3Place | null;
  onSaved: (place: BackupPlace) => void;
  onClose: () => void;
  /** To the choice of what kind of place it is. */
  onBack?: () => void;
  onUnauthorized?: () => void;
};

const ADDRESS_HINT = {
  aws: "",
  r2: "https://….r2.cloudflarestorage.com",
  b2: "s3.eu-central-003.backblazeb2.com",
  other: "http://192.168.1.20:9000",
};

/** Connects a bucket to copy backups to, or changes how one is reached. It's tried out before it's saved. */
export default function PlaceDialog({ place, onSaved, onClose, onBack, onUnauthorized }: Props) {
  const { t } = useTranslation(["app", "common"]);
  const [fields, setFields] = React.useState<PlaceFields>(() => {
    if (!place) return emptyPlace();
    const { kind, service, address, region, bucket, folder, access_key: accessKey } = place;
    return { kind, service, address, region, bucket, folder, access_key: accessKey, secret_key: "" };
  });
  const [encrypt, setEncrypt] = React.useState(false);
  const [password, setPassword] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const { service } = fields;
  const secret = encrypt ? password : null;

  const field = (
    name: "address" | "region" | "bucket" | "folder" | "access_key" | "secret_key",
    extra: object = {},
  ) => (
    <TextField
      size="small"
      fullWidth
      label={t(k(name === "bucket" ? "places.bucketName" : `places.${name}`))}
      value={fields[name]}
      disabled={saving}
      onChange={(event) => {
        const { value } = event.target;
        setFields((previous) => ({ ...previous, [name]: value }));
      }}
      {...extra}
    />
  );
  const plain = { autoComplete: "off", autoCapitalize: "none", spellCheck: false };

  const save = async (takeOver = false) => {
    setSaving(true);
    setProblem(null);
    try {
      onSaved(
        await (place
          ? backupsApi.changePlace(place.id, fields)
          : backupsApi.addPlace({ ...fields, password: secret, take_over: takeOver })),
      );
      onClose();
    } catch (err) {
      setSaving(false);
      if (err instanceof UnauthorizedError) return onUnauthorized?.();
      const code = requestCode(err);
      // Its password is what's asked for next.
      if (code === "place_password_needed") setEncrypt(true);
      setProblem(code ?? "unexpected");
    }
  };

  return (
    <Dialog open onClose={saving ? undefined : onClose} fullWidth maxWidth="sm" aria-labelledby="backup-place-title">
      <Box
        component="form"
        noValidate
        sx={{ display: "contents" }}
        onSubmit={(event: React.FormEvent) => {
          event.preventDefault();
          // Its own form: this dialog is opened from another.
          event.stopPropagation();
          if (!saving && placeReady(fields, secret, place !== null)) void save();
        }}
      >
        <DialogTitle id="backup-place-title">{t(k(place ? "places.changeTitle" : "places.addTitle"))}</DialogTitle>
        <DialogContent>
          <Stack spacing={2}>
            {problem && (
              <Alert
                severity={problem === "place_taken" ? "warning" : "error"}
                action={
                  problem === "place_taken" && !place ? (
                    <Button color="inherit" size="small" disabled={saving} onClick={() => void save(true)}>
                      {t(k("places.takeOver"))}
                    </Button>
                  ) : undefined
                }
              >
                {errorText(t, problem)}
              </Alert>
            )}
            <Box>
              <Segmented
                label={t(k("places.service"))}
                value={service}
                disabled={saving}
                options={PLACE_SERVICES.map((value) => ({
                  value,
                  label: SERVICE_NAMES[value] ?? t(k("places.other")),
                }))}
                onChange={(value) =>
                  setFields((previous) => ({ ...previous, service: value, address: "", region: "" }))
                }
              />
            </Box>
            {service !== "aws" &&
              field("address", { placeholder: ADDRESS_HINT[service], slotProps: { htmlInput: plain } })}
            <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" } }}>
              {field("bucket", { slotProps: { htmlInput: plain } })}
              {field("folder", { slotProps: { htmlInput: plain } })}
              {(service === "aws" || service === "other") && (
                <Box sx={{ gridColumn: "1 / -1" }}>
                  {field("region", {
                    placeholder: service === "aws" ? "eu-central-1" : "us-east-1",
                    helperText: service === "other" ? t(k("places.regionHelp")) : undefined,
                    slotProps: { htmlInput: plain },
                  })}
                </Box>
              )}
              {field("access_key", { slotProps: { htmlInput: plain } })}
              {field("secret_key", {
                type: "password",
                placeholder: place ? t(k("places.unchanged")) : undefined,
                slotProps: {
                  htmlInput: { ...plain, autoComplete: "new-password" },
                  inputLabel: place ? { shrink: true } : undefined,
                },
              })}
            </Box>
            {!place && (
              <EncryptBox
                on={encrypt}
                password={password}
                disabled={saving}
                onSwitch={setEncrypt}
                onPassword={setPassword}
              />
            )}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Link
            href={`${BACKUP_GUIDE}#an-s3-bucket`}
            target="_blank"
            rel="noopener noreferrer"
            variant="body2"
            sx={{ mr: "auto" }}
          >
            {t(k("places.guide"))}
          </Link>
          <Button onClick={onBack ?? onClose} disabled={saving}>
            {t(onBack ? "common:back" : "common:cancel")}
          </Button>
          <Button
            type="submit"
            variant="contained"
            loading={saving}
            disabled={!placeReady(fields, secret, place !== null)}
          >
            {t(k(place ? "places.testSave" : "places.connect"))}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
