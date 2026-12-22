import React from "react";
import { Trans, useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Link from "@mui/material/Link";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import UploadFileOutlinedIcon from "@mui/icons-material/UploadFileOutlined";
import { type BackupPlace, backupsApi } from "../../api/backups";
import { UnauthorizedError } from "../../api/client";
import FileDropZone from "../../components/FileDropZone";
import EncryptBox from "./EncryptBox";
import { BACKUP_GUIDE, errorText, k, requestCode } from "./parts";
import { enableDriveUrl, GOOGLE_SETUP, readClientFile } from "./places";

export type DrivePlace = Extract<BackupPlace, { kind: "drive" }>;

type Props = {
  /** The place to sign in to again; a new one without. */
  place: DrivePlace | null;
  onSaved: (place: BackupPlace) => void;
  onClose: () => void;
  /** To the choice of what kind of place it is. */
  onBack?: () => void;
  onUnauthorized?: () => void;
};

const STEPS = ["project", "file", "enable", "signIn"] as const;
type Step = 0 | 1 | 2 | 3;

const plain = { autoComplete: "off", autoCapitalize: "none", spellCheck: false };

/** A piece of Google's page as it looks at this step, for the eye to find it by. */
function Picture({ address, lit, children }: { address: string; lit?: boolean; children: React.ReactNode }) {
  return (
    <Box
      aria-hidden
      sx={{ border: 1, borderColor: "divider", borderRadius: 2, overflow: "hidden", maxWidth: 380, fontSize: 13 }}
    >
      <Stack
        direction="row"
        spacing={0.75}
        alignItems="center"
        sx={{
          px: 1.5,
          py: 0.75,
          bgcolor: "action.hover",
          ...(lit && { boxShadow: "inset 0 0 0 2px", color: "primary.main" }),
        }}
      >
        {!lit && <LockOutlinedIcon sx={{ fontSize: 13 }} />}
        <Box component="b" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {address}
        </Box>
      </Stack>
      <Box sx={{ px: 1.5, py: 1.25, color: "text.secondary" }}>{children}</Box>
    </Box>
  );
}

/** One of Google's radio buttons in a picture. */
const Radio = ({ label, on }: { label: string; on?: boolean }) => (
  <Stack
    direction="row"
    spacing={1}
    alignItems="center"
    sx={{ py: 0.25, ...(on && { color: "text.primary", fontWeight: 600 }) }}
  >
    <Box
      sx={{
        width: 14,
        height: 14,
        borderRadius: "50%",
        border: on ? 4 : 1.5,
        borderColor: on ? "primary.main" : "text.disabled",
      }}
    />
    <span>{label}</span>
  </Stack>
);

const OpenGoogle = ({
  href,
  label,
  main,
  onClick,
}: {
  href: string;
  label: string;
  main?: boolean;
  onClick?: () => void;
}) => (
  <Button
    variant={main ? "contained" : "outlined"}
    size="small"
    startIcon={<OpenInNewIcon />}
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    onClick={onClick}
    sx={{ alignSelf: "flex-start" }}
  >
    {label}
  </Button>
);

/** Connects a Google Drive, one step at a time: the admin makes a Google project of their own, as Google lets no
 *  self-hosted app share one, gives Thingport its file, turns Drive on and signs in. */
export default function DriveDialog({ place, onSaved, onClose, onBack, onUnauthorized }: Props) {
  const { t } = useTranslation(["app", "common"]);
  /** A place there is only has to be signed in to again, unless it's the client that Google refuses. */
  const [first] = React.useState<Step>(!place ? 0 : place.error?.code === "drive_project" ? 1 : 3);
  const [step, setStep] = React.useState<Step>(first);
  const [client, setClient] = React.useState({ client_id: "", client_secret: "" });
  const [project, setProject] = React.useState<string | null>(null);
  const [fileName, setFileName] = React.useState<string | null>(null);
  const [typing, setTyping] = React.useState(false);
  /** Google's page to turn Drive on was opened: easily missed, as signing in works without it. */
  const [enableOpened, setEnableOpened] = React.useState(false);
  const [signIn, setSignIn] = React.useState<{ id: string; url: string } | null>(null);
  const [address, setAddress] = React.useState("");
  const [folder, setFolder] = React.useState("Thingport backups");
  const [encrypt, setEncrypt] = React.useState(false);
  const [password, setPassword] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const input = React.useRef<HTMLInputElement>(null);
  const placeId = place?.id;

  /** Goes to a step; to the last one with a sign-in begun, as its link is made by the server. */
  const go = (to: Step) => {
    setProblem(null);
    setStep(to);
  };
  const begin = React.useCallback(
    async (stopped: () => boolean = () => false) => {
      setSignIn(null);
      setAddress("");
      try {
        const begun = await backupsApi.driveSignIn(
          placeId && !client.client_id
            ? { place: placeId }
            : { client_id: client.client_id.trim(), client_secret: client.client_secret.trim() },
        );
        if (!stopped()) setSignIn(begun);
      } catch (err) {
        if (stopped()) return;
        if (err instanceof UnauthorizedError) return onUnauthorized?.();
        setProblem(requestCode(err) ?? "unexpected");
      }
    },
    [client, placeId, onUnauthorized],
  );
  React.useEffect(() => {
    if (step !== 3) return;
    let stopped = false;
    void begin(() => stopped);
    return () => {
      stopped = true;
    };
  }, [step, begin]);

  const take = async (file: File) => {
    const read = file.size < 100_000 ? readClientFile(await file.text()) : null;
    if (!read || read === "web") {
      setFileName(null);
      return setProblem(read ? "web" : "file");
    }
    setProblem(null);
    setClient({ client_id: read.client_id, client_secret: read.client_secret });
    setProject(read.project);
    setFileName(file.name);
  };

  const save = async (takeOver = false) => {
    if (!signIn) return;
    setSaving(true);
    setProblem(null);
    const fields = { kind: "drive" as const, sign_in: signIn.id, address: address.trim(), folder: folder.trim() };
    try {
      onSaved(
        await (place
          ? backupsApi.changePlace(place.id, { ...fields, folder: place.folder })
          : backupsApi.addPlace({ ...fields, password: encrypt ? password : null, take_over: takeOver })),
      );
      onClose();
    } catch (err) {
      setSaving(false);
      if (err instanceof UnauthorizedError) return onUnauthorized?.();
      const code = requestCode(err);
      if (code === "place_password_needed") setEncrypt(true);
      // Its code is used up, or was for a sign-in the server has forgotten.
      if (code === "drive_expired" || code === "drive_refused") void begin();
      setProblem(code ?? "unexpected");
    }
  };

  const typed = Boolean(client.client_id.trim() && client.client_secret.trim());
  const ready =
    step === 1
      ? typed
      : step !== 3 || Boolean(signIn && address.trim() && folder.trim() && (!encrypt || password.length >= 8));
  const next = () => {
    if (step < 3) go((step + 1) as Step);
    else void save();
  };
  const back = step === first ? (onBack ?? onClose) : () => go((step - 1) as Step);
  const name = STEPS[step];
  const list = (keys: string[]) => (
    <Box component="ol" sx={{ m: 0, pl: 2.5, "& li": { py: 0.25 } }}>
      {keys.map((key) => (
        <Typography key={key} component="li" variant="body2" color="text.secondary">
          <Trans
            t={t}
            i18nKey={k(`drive.${key}`)}
            components={{ b: <Box component="b" sx={{ color: "text.primary" }} /> }}
          />
        </Typography>
      ))}
    </Box>
  );
  const enableUrl = enableDriveUrl(client.client_id || (place?.client_id ?? ""), project);

  return (
    <Dialog open onClose={saving ? undefined : onClose} fullWidth maxWidth="sm" aria-labelledby="backup-drive-title">
      <Box
        component="form"
        noValidate
        sx={{ display: "contents" }}
        onSubmit={(event: React.FormEvent) => {
          event.preventDefault();
          // Its own form: this dialog is opened from another.
          event.stopPropagation();
          if (!saving && ready) next();
        }}
      >
        <DialogTitle id="backup-drive-title" sx={{ pb: 1 }}>
          Google Drive
        </DialogTitle>
        <DialogContent>
          <Stack
            key={step}
            spacing={2}
            sx={{
              "@keyframes driveStepIn": { from: { opacity: 0, transform: "translateX(8px)" }, to: { opacity: 1 } },
              animation: "driveStepIn 200ms ease-out",
              "@media (prefers-reduced-motion: reduce)": { animation: "none" },
            }}
          >
            {!place && (
              <Box>
                <Stack direction="row" spacing={0.75} aria-hidden sx={{ mb: 1 }}>
                  {STEPS.map((one, index) => (
                    <Box
                      key={one}
                      sx={{ flex: 1, height: 4, borderRadius: 1, bgcolor: index <= step ? "primary.main" : "divider" }}
                    />
                  ))}
                </Stack>
                <Typography variant="caption" color="text.secondary">
                  {t(k("drive.step"), { step: step + 1, steps: STEPS.length })}
                </Typography>
              </Box>
            )}
            <Typography variant="subtitle1" component="h3" fontWeight={600} sx={{ mt: "0 !important" }}>
              {t(k(place && step === 3 ? "drive.again" : `drive.${name}Title`))}
            </Typography>
            {problem && (
              <Alert
                severity={problem === "place_taken" ? "warning" : "error"}
                action={
                  problem === "place_taken" && !place ? (
                    <Button color="inherit" size="small" disabled={saving} onClick={() => void save(true)}>
                      {t(k("places.takeOver"))}
                    </Button>
                  ) : problem === "drive_off" ? (
                    <Button color="inherit" size="small" href={enableUrl} target="_blank" rel="noopener noreferrer">
                      {t(k("drive.enableOpen"))}
                    </Button>
                  ) : undefined
                }
              >
                {problem === "web" || problem === "file" ? t(k(`drive.${problem}Wrong`)) : errorText(t, problem)}
              </Alert>
            )}

            {name === "project" && (
              <>
                {list(["project1", "project2", "project3"])}
                <Picture address="console.cloud.google.com">
                  <Box sx={{ mb: 0.5 }}>Application type</Box>
                  <Radio label="Web application" />
                  <Radio label="Desktop app" on />
                </Picture>
                <OpenGoogle href={GOOGLE_SETUP} label={t(k("drive.projectOpen"))} />
              </>
            )}

            {name === "file" && (
              <>
                <Typography variant="body2" color="text.secondary">
                  {t(k("drive.fileText"))}
                </Typography>
                <FileDropZone title={t(k("drive.drop"))} onFiles={([file]) => void take(file)}>
                  <Button
                    fullWidth
                    variant="outlined"
                    color={fileName ? "success" : "inherit"}
                    startIcon={fileName ? <CheckCircleIcon /> : <UploadFileOutlinedIcon />}
                    onClick={() => input.current?.click()}
                    sx={{ py: 3, borderStyle: "dashed", textTransform: "none", overflowWrap: "anywhere" }}
                  >
                    {fileName ?? t(k("drive.choose"))}
                  </Button>
                </FileDropZone>
                <input
                  ref={input}
                  type="file"
                  accept=".json,application/json"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void take(file);
                  }}
                />
                {typing ? (
                  <Stack spacing={2}>
                    {(["client_id", "client_secret"] as const).map((field) => (
                      <TextField
                        key={field}
                        size="small"
                        fullWidth
                        type={field === "client_secret" ? "password" : "text"}
                        label={t(k(`drive.${field}`))}
                        value={client[field]}
                        onChange={(event) => {
                          const { value } = event.target;
                          setFileName(null);
                          setProject(null);
                          setClient((previous) => ({ ...previous, [field]: value }));
                        }}
                        slotProps={{
                          htmlInput: { ...plain, autoComplete: field === "client_secret" ? "new-password" : "off" },
                        }}
                      />
                    ))}
                  </Stack>
                ) : (
                  <Button size="small" onClick={() => setTyping(true)} sx={{ alignSelf: "flex-start" }}>
                    {t(k("drive.paste"))}
                  </Button>
                )}
              </>
            )}

            {name === "enable" && (
              <>
                <Typography variant="body2" color="text.secondary">
                  <Trans
                    t={t}
                    i18nKey={k("drive.enableText")}
                    components={{ b: <Box component="b" sx={{ color: "text.primary" }} /> }}
                  />
                </Typography>
                <Picture address="console.cloud.google.com">
                  <Stack direction="row" alignItems="center">
                    <Box component="b" sx={{ flex: 1, color: "text.primary" }}>
                      Google Drive API
                    </Box>
                    <Box
                      sx={{ px: 1.5, py: 0.5, borderRadius: 1, bgcolor: "primary.main", color: "primary.contrastText" }}
                    >
                      Enable
                    </Box>
                  </Stack>
                </Picture>
                <OpenGoogle
                  href={enableUrl}
                  label={t(k("drive.enableOpen"))}
                  main={!enableOpened}
                  onClick={() => setEnableOpened(true)}
                />
              </>
            )}

            {name === "signIn" && (
              <>
                {list(["signIn1", "signIn2"])}
                <Picture address="localhost/?state=…&code=4/0Adk…" lit>
                  <Box component="b" sx={{ color: "text.primary" }}>
                    {t(k("drive.noPage"))}
                  </Box>
                  <div>{t(k("drive.noPageText"))}</div>
                </Picture>
                {signIn ? (
                  <OpenGoogle href={signIn.url} label={t(k("drive.signInOpen"))} />
                ) : (
                  !problem && <CircularProgress size={22} />
                )}
                <TextField
                  size="small"
                  fullWidth
                  label={t(k("drive.address"))}
                  placeholder="http://localhost/?state=…"
                  value={address}
                  disabled={saving || !signIn}
                  onChange={(event) => setAddress(event.target.value)}
                  slotProps={{ htmlInput: plain }}
                />
                {!place && (
                  <>
                    <TextField
                      size="small"
                      fullWidth
                      label={t(k("places.folder"))}
                      value={folder}
                      disabled={saving}
                      onChange={(event) => setFolder(event.target.value)}
                      slotProps={{ htmlInput: { ...plain, maxLength: 100 } }}
                    />
                    <EncryptBox
                      on={encrypt}
                      password={password}
                      disabled={saving}
                      onSwitch={setEncrypt}
                      onPassword={setPassword}
                    />
                  </>
                )}
              </>
            )}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Link
            href={`${BACKUP_GUIDE}#google-drive`}
            target="_blank"
            rel="noopener noreferrer"
            variant="body2"
            sx={{ mr: "auto" }}
          >
            {t(k("places.guide"))}
          </Link>
          <Button onClick={back} disabled={saving}>
            {t(place && step === first ? "common:cancel" : "common:back")}
          </Button>
          <Button
            type="submit"
            variant={name === "enable" && !enableOpened ? "text" : "contained"}
            loading={saving}
            disabled={!ready}
          >
            {t(k(step < 3 ? "drive.next" : place ? "places.testSave" : "places.connect"))}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
