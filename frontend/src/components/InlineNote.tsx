import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import type { SxProps, Theme } from "@mui/material/styles";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutline";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutline";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
import type { StatusTone } from "../theme";

export type NoteTone = StatusTone | "neutral";

const ICONS: Record<NoteTone, ReactNode> = {
  info: <InfoOutlinedIcon />,
  success: <CheckCircleOutlineIcon />,
  warning: <WarningAmberIcon />,
  error: <ErrorOutlineIcon />,
  neutral: <InfoOutlinedIcon />,
};

type Props = {
  tone: NoteTone;
  /** In place of the tone's own icon. */
  icon?: ReactNode;
  /** A small button after the text, such as Retry. */
  action?: ReactNode;
  /** Read out by screen readers when it appears: for a failure or result that arrives on its own, not for guidance
   *  that's there from the start. */
  announce?: boolean;
  children: ReactNode;
  sx?: SxProps<Theme>;
};

/** A line of small text after an icon in the tone's colour: a note beside what it's about, quieter than an alert. Only
 *  the icon is coloured, so a page of them stays calm; neutral ones are grey throughout. */
export default function InlineNote({ tone, icon, action, announce, children, sx }: Props) {
  const neutral = tone === "neutral";
  return (
    <Stack
      direction="row"
      spacing={0.75}
      alignItems="flex-start"
      role={announce ? (tone === "error" || tone === "warning" ? "alert" : "status") : undefined}
      sx={sx}
    >
      <Box
        aria-hidden
        sx={{
          display: "flex",
          mt: "1px",
          color: neutral ? "text.secondary" : `${tone}.main`,
          "& svg": { fontSize: 16 },
        }}
      >
        {icon ?? ICONS[tone]}
      </Box>
      <Typography
        variant="caption"
        component="div"
        sx={{ flex: 1, minWidth: 0, lineHeight: 1.5, color: neutral ? "text.secondary" : "text.primary" }}
      >
        {children}
      </Typography>
      {action && <Box sx={{ flex: "none", mt: -0.5 }}>{action}</Box>}
    </Stack>
  );
}
