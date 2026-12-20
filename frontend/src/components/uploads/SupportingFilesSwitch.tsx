import React from "react";
import { keyframes } from "@emotion/react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Switch from "@mui/material/Switch";
import Typography from "@mui/material/Typography";
import HelpTip from "../HelpTip";

const noteIn = keyframes`
  from { opacity: 0; transform: translateY(-2px); }
  to { opacity: 1; transform: none; }
`;

type Props = {
  on: boolean;
  /** The admin's limit is Off: shown off, and can't be turned on. */
  locked: boolean;
  onChange: (on: boolean) => void;
  /** Keeping them may cost something on a link the import has, such as one of MakerWorld's daily downloads. */
  costNote?: string | null;
};

/** An import's "Include supporting files" switch (Q11), with a line under it saying what keeping them costs, or why it
 *  can't be turned on. */
export default function SupportingFilesSwitch({ on, locked, onChange, costNote }: Props) {
  const { t } = useTranslation("app");
  const id = React.useId();
  const note = locked ? t("addMenu.supportingFiles.off") : on ? (costNote ?? null) : null;
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 1.5 }}>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography
          component="label"
          htmlFor={`${id}-switch`}
          variant="body2"
          sx={{
            fontWeight: 600,
            color: locked ? "text.disabled" : "text.primary",
            cursor: locked ? "default" : "pointer",
          }}
        >
          {t("addMenu.supportingFiles.label")}
        </Typography>
        <HelpTip text={t("addMenu.supportingFiles.help")} />
        {note && (
          <Typography
            key={note}
            id={`${id}-note`}
            variant="caption"
            color="text.secondary"
            component="div"
            sx={{
              animation: `${noteIn} 200ms ease-out`,
              "@media (prefers-reduced-motion: reduce)": { animation: "none" },
            }}
          >
            {note}
          </Typography>
        )}
      </Box>
      <Switch
        id={`${id}-switch`}
        checked={on && !locked}
        disabled={locked}
        onChange={(event) => onChange(event.target.checked)}
        inputProps={note ? { "aria-describedby": `${id}-note` } : undefined}
      />
    </Box>
  );
}
