import { useEffect, useRef } from "react";
import type React from "react";
import { useTranslation } from "react-i18next";
import { keyframes } from "@emotion/react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ToggleButton from "@mui/material/ToggleButton";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import HighlightAltIcon from "@mui/icons-material/HighlightAlt";
import SelectAllIcon from "@mui/icons-material/SelectAll";
import CloseIcon from "@mui/icons-material/Close";
import type { Selection } from "../../hooks/useSelection";

const slideIn = keyframes`
  from { opacity: 0; transform: translateX(-8px); }
  to   { opacity: 1; transform: none; }
`;

const SELECT_ICON = <HighlightAltIcon fontSize="small" />;

type Props = {
  selection: Selection<unknown>;
  /** Items "select all" can take: the loaded, selectable ones. */
  total: number;
  /** More are still to load, so "select all" says it only takes the loaded ones. */
  hasMore?: boolean;
  /** An action is running: the toolbar holds still until it's done. */
  busy?: boolean;
  labels: { enter: string; exit: string; toolbar: string; selectAllLoaded: string };
  /** The mode toggle's icon, for a mode that's more than selecting (the dashboard's edit mode). */
  icon?: React.ReactNode;
  /** The actions, as `SelectionAction`s. */
  children: React.ReactNode;
  /** Menus and dialogs the actions open, mounted outside the toolbar. */
  dialogs?: React.ReactNode;
};

/** A grid's select-mode toggle and, while it's on, its actions, the count (with a clear button once anything is
 *  picked) and select all. */
export default function SelectionToolbar({
  selection,
  total,
  hasMore = false,
  busy = false,
  labels,
  icon = SELECT_ICON,
  children,
  dialogs,
}: Props) {
  const { t } = useTranslation(["models", "common"]);
  const { active } = selection;
  const count = selection.selected.length;
  const allSelected = count > 0 && count === total;
  const selectAllLabel = hasMore ? labels.selectAllLoaded : t("common:selectAll");
  const clearLabel = t("common:clearSelection");
  const clearRef = useRef<HTMLButtonElement>(null);
  const selectAllRef = useRef<HTMLButtonElement>(null);
  // Clearing hides the × and selecting all disables select all: the focus moves to the other one instead of dropping.
  const focusNext = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    focusNext.current?.focus();
    focusNext.current = null;
  });
  const keepFocus = (event: React.MouseEvent<HTMLButtonElement>, next: React.RefObject<HTMLButtonElement | null>) => {
    if (event.currentTarget === document.activeElement) focusNext.current = next.current;
  };
  const toggleLabel = active ? labels.exit : labels.enter;

  return (
    <Stack direction="row" alignItems="center" spacing={0.5} sx={{ flexWrap: "wrap", rowGap: 0.5 }}>
      <Tooltip title={toggleLabel}>
        <ToggleButton
          value="select"
          size="small"
          selected={active}
          onChange={() => selection.setActive(!active)}
          aria-label={toggleLabel}
          sx={{ px: 1 }}
        >
          {icon}
        </ToggleButton>
      </Tooltip>
      {active && (
        <Stack
          direction="row"
          alignItems="center"
          spacing={0.25}
          role="toolbar"
          aria-label={labels.toolbar}
          sx={{
            flexWrap: "wrap",
            rowGap: 0.5,
            animation: `${slideIn} 200ms ease-out`,
            "@media (prefers-reduced-motion: reduce)": { animation: "none" },
          }}
        >
          {children}
          <Divider orientation="vertical" flexItem sx={{ mx: 0.75 }} />
          {/* Once anything is picked the count becomes a chip whose × clears it. The × keeps its place while hidden,
              so select all doesn't shift under the pointer. */}
          <Box
            sx={{
              display: "inline-flex",
              alignItems: "center",
              height: 24,
              pl: 1,
              pr: 0.25,
              border: 1,
              borderRadius: 999,
              borderColor: count ? "primary.main" : "transparent",
              color: count ? "primary.main" : "text.secondary",
              transition: "border-color 150ms, color 150ms",
              "@media (prefers-reduced-motion: reduce)": { transition: "none" },
            }}
          >
            <Typography
              variant="caption"
              aria-live="polite"
              sx={{ color: "inherit", fontWeight: count ? 600 : undefined, whiteSpace: "nowrap", minWidth: 56 }}
            >
              {t("models:selection.count", { count })}
            </Typography>
            {/* No title once hidden, so a tooltip left open under the pointer closes with it. */}
            <Tooltip title={count ? clearLabel : ""}>
              <Box
                component="span"
                sx={{
                  display: "inline-flex",
                  visibility: count ? "visible" : "hidden",
                  opacity: count ? 1 : 0,
                  transform: count ? "none" : "scale(0.6)",
                  // Visible at once when shown, so it can take the focus; hidden only after fading out.
                  transition: `opacity 150ms, transform 150ms, visibility 0s ${count ? "0s" : "150ms"}`,
                  "@media (prefers-reduced-motion: reduce)": { transition: "none" },
                }}
              >
                <IconButton
                  ref={clearRef}
                  size="small"
                  aria-label={clearLabel}
                  disabled={busy}
                  onClick={(event) => {
                    keepFocus(event, selectAllRef);
                    selection.clear();
                  }}
                  sx={{ p: 0.25, color: "inherit" }}
                >
                  <CloseIcon sx={{ fontSize: 15 }} />
                </IconButton>
              </Box>
            </Tooltip>
          </Box>
          <Tooltip title={selectAllLabel}>
            <span>
              <IconButton
                ref={selectAllRef}
                size="small"
                aria-label={selectAllLabel}
                disabled={total === 0 || allSelected || busy}
                onClick={(event) => {
                  keepFocus(event, clearRef);
                  selection.selectAll();
                }}
              >
                <SelectAllIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        </Stack>
      )}
      {dialogs}
    </Stack>
  );
}

type ActionProps = {
  label: string;
  /** Says why it's disabled, in place of the label, when that isn't obvious. */
  hint?: string;
  icon: React.ReactNode;
  disabled?: boolean;
  /** Whether the action's menu is open, for actions that open a menu. */
  menuOpen?: boolean;
  onClick: (event: React.MouseEvent<HTMLElement>) => void;
};

/** An icon button in the selection toolbar, its label as tooltip and accessible name. */
export function SelectionAction({ label, hint, icon, disabled = false, menuOpen, onClick }: ActionProps) {
  return (
    <Tooltip title={disabled && hint ? hint : label}>
      {/* A disabled button fires no events, so the span keeps the tooltip working. */}
      <span>
        <IconButton
          size="small"
          aria-label={label}
          aria-haspopup={menuOpen === undefined ? undefined : "menu"}
          aria-expanded={menuOpen}
          disabled={disabled}
          onClick={onClick}
        >
          {icon}
        </IconButton>
      </span>
    </Tooltip>
  );
}
