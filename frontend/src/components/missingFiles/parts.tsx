import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import RollingNumber from "../RollingNumber";

// The counts and the action cards of the missing-files dialog's tabs.

export function Stat({ count, label, tone }: { count: number; label: string; tone?: "warning" | "error" }) {
  return (
    <Box
      sx={{
        flex: 1,
        minWidth: 0,
        px: 1.5,
        py: 1,
        borderRadius: 1,
        border: 1,
        borderColor: "divider",
        opacity: count ? 1 : 0.55,
      }}
    >
      <Typography variant="h6" sx={{ lineHeight: 1.2, color: count && tone ? `${tone}.main` : "text.primary" }}>
        <RollingNumber value={count} />
      </Typography>
      <Typography variant="caption" color="text.secondary" noWrap component="div">
        {label}
      </Typography>
    </Box>
  );
}

export function ActionTile({
  icon,
  title,
  detail,
  destructive,
  disabled,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
  destructive?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <ButtonBase
      disabled={disabled}
      onClick={onClick}
      sx={{
        flex: 1,
        minWidth: 0,
        p: 1.5,
        borderRadius: 1.5,
        border: 1,
        borderColor: "divider",
        textAlign: "left",
        alignItems: "flex-start",
        transition: "border-color 150ms, background-color 150ms, transform 150ms",
        "&:hover:not(.Mui-disabled)": {
          borderColor: destructive ? "error.main" : "primary.main",
          bgcolor: (theme) => (destructive ? theme.palette.error.main : theme.palette.primary.main) + "0f",
          transform: "translateY(-1px)",
        },
        "&.Mui-focusVisible": {
          outline: (theme) => `2px solid ${destructive ? theme.palette.error.main : theme.palette.primary.main}`,
          outlineOffset: 2,
        },
        "&.Mui-disabled": { opacity: 0.5 },
        "@media (prefers-reduced-motion: reduce)": {
          transition: "none",
          "&:hover:not(.Mui-disabled)": { transform: "none" },
        },
      }}
    >
      <Stack direction="row" spacing={1.25} alignItems="flex-start" sx={{ minWidth: 0 }}>
        <Box sx={{ color: destructive ? "error.main" : "primary.main", display: "flex", mt: 0.25 }}>{icon}</Box>
        <Stack spacing={0.25} sx={{ minWidth: 0 }}>
          <Typography variant="subtitle2">{title}</Typography>
          <Typography variant="caption" color="text.secondary">
            {detail}
          </Typography>
        </Stack>
      </Stack>
    </ButtonBase>
  );
}
