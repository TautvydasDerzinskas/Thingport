import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Collapse from "@mui/material/Collapse";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import Stack from "@mui/material/Stack";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import VisibilityOffOutlinedIcon from "@mui/icons-material/VisibilityOffOutlined";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";
import { k } from "./parts";

type Props = {
  on: boolean;
  password: string;
  disabled: boolean;
  onSwitch: (on: boolean) => void;
  onPassword: (password: string) => void;
};

/** Whether a new place's copies are encrypted, and with which password. */
export default function EncryptBox({ on, password, disabled, onSwitch, onPassword }: Props) {
  const { t } = useTranslation("app");
  const [shown, setShown] = React.useState(false);
  return (
    <Box sx={{ border: 1, borderColor: "divider", borderRadius: 2, px: 1.5, py: 1 }}>
      <Stack component="label" direction="row" spacing={1.5} alignItems="center" sx={{ cursor: "pointer" }}>
        <LockOutlinedIcon fontSize="small" color="action" aria-hidden />
        <Box sx={{ flex: 1 }}>
          <Typography variant="body2" fontWeight={600}>
            {t(k("places.encrypt"))}
          </Typography>
          <Typography variant="caption" color={on ? "warning.main" : "text.secondary"}>
            {t(k(on ? "places.encryptWarning" : "places.encryptHelp"))}
          </Typography>
        </Box>
        <Switch checked={on} disabled={disabled} onChange={(event) => onSwitch(event.target.checked)} />
      </Stack>
      <Collapse in={on} unmountOnExit>
        <TextField
          size="small"
          fullWidth
          sx={{ mt: 1.5, mb: 0.5 }}
          type={shown ? "text" : "password"}
          label={t(k("places.password"))}
          helperText={t(k("places.passwordHelp"))}
          value={password}
          disabled={disabled}
          onChange={(event) => onPassword(event.target.value)}
          slotProps={{
            htmlInput: { autoCapitalize: "none", spellCheck: false, autoComplete: "new-password" },
            input: {
              endAdornment: (
                <InputAdornment position="end">
                  <Tooltip title={t(k(shown ? "places.hide" : "places.show"))}>
                    <IconButton
                      size="small"
                      edge="end"
                      aria-label={t(k(shown ? "places.hide" : "places.show"))}
                      onClick={() => setShown(!shown)}
                    >
                      {shown ? (
                        <VisibilityOffOutlinedIcon fontSize="small" />
                      ) : (
                        <VisibilityOutlinedIcon fontSize="small" />
                      )}
                    </IconButton>
                  </Tooltip>
                </InputAdornment>
              ),
            },
          }}
        />
      </Collapse>
    </Box>
  );
}
