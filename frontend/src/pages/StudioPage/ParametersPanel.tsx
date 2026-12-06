import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { keyframes } from "@mui/material/styles";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import ButtonBase from "@mui/material/ButtonBase";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import AddRoundedIcon from "@mui/icons-material/AddRounded";
import ArrowDropDownIcon from "@mui/icons-material/ArrowDropDown";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import type { StudioDocument } from "../../studio/document";
import {
  checkParameterName,
  expressionNames,
  PARAMETER_NAME_LENGTH,
  PARAMETER_UNITS,
  type ParameterUnit,
} from "../../studio/expressions";
import { NumberField } from "./fields";
import type { ParameterQueue } from "./parameterQueue";
import { EMPTY_PARAMETER_DRAFT, type ParameterDraft } from "./parametersPlace";
import { featureLabel } from "./labels";
import type { RunCommand } from "./useStudioDesign";
import { useDesignUnits } from "./units";

// The design's parameters, in a panel narrow enough to sit beside the view: named numbers its sizes can follow as
// formulas, each with its unit as in CAD (a length, an angle or none). Changing one works every formula that uses it
// out again, as set_parameter does for an assistant.

const appear = keyframes`from { opacity: 0; transform: translateY(-4px); }`;

type Props = {
  doc: StudioDocument | null;
  run: RunCommand;
  /** The design's values on their way to set_parameter. The page keeps it, so a value waiting outlasts the panel moving
   *  between floating and docked. */
  queue: ParameterQueue;
  /** The parameter being added, null when none is; kept by the page for the same reason. */
  draft: ParameterDraft | null;
  onDraft: React.Dispatch<React.SetStateAction<ParameterDraft | null>>;
};

export default function ParametersPanel({ doc, run, queue, draft, onDraft }: Props) {
  const { t } = useTranslation("app");
  const parameters = doc?.parameters ?? [];
  const adding = draft !== null;
  // Drawn again as what's waiting or on its way changes, so each field and unit shows it.
  useSyncExternalStore(queue.subscribe, queue.version);
  // The parameters as last drawn, for a field taken away to tell whether its parameter went with it. Set before a
  // removed field's own effects end, which is when it asks.
  const present = useRef(new Set<string>());
  useLayoutEffect(() => {
    present.current = new Set(parameters.map((parameter) => parameter.name));
  });
  const [menu, setMenu] = useState<{ name: string; at: HTMLElement | { top: number; left: number } } | null>(null);

  // Which fields follow each parameter, as "Box 1 width".
  const uses = useMemo(() => {
    const found = new Map<string, string[]>();
    for (const feature of doc?.features ?? [])
      for (const [field, expression] of Object.entries(feature.expressions ?? {})) {
        let names: string[] = [];
        try {
          names = expressionNames(expression);
        } catch {
          // A formula that can't be read uses nothing.
        }
        for (const each of names) found.set(each, [...(found.get(each) ?? []), `${featureLabel(feature, t)} ${field}`]);
      }
    return found;
  }, [doc, t]);

  const menuParameter = menu && parameters.find((parameter) => parameter.name === menu.name);
  const menuUses = menu ? (uses.get(menu.name) ?? []) : [];

  return (
    // Enter on a button here presses it: the view's own Enter, which finishes a shape being sketched, stays out.
    <Box sx={{ p: 1, pt: 0.75 }} onKeyDown={(event) => event.key === "Enter" && event.stopPropagation()}>
      {parameters.length ? (
        <Stack component="ul" spacing={0.25} sx={{ listStyle: "none", m: 0, p: 0 }}>
          {parameters.map((parameter) => {
            const usedBy = uses.get(parameter.name) ?? [];
            const usedText = usedBy.length
              ? t("studio.parameters.uses", { count: usedBy.length })
              : t("studio.parameters.unused");
            const moreLabel = t("studio.parameters.more", { name: parameter.name });
            return (
              <Stack
                component="li"
                key={parameter.name}
                direction="row"
                alignItems="center"
                spacing={0.75}
                onContextMenu={(event) => {
                  // The value's field keeps the browser's own menu, for cut, copy and paste.
                  if (event.target instanceof HTMLElement && event.target.closest("input, textarea")) return;
                  event.preventDefault();
                  setMenu({ name: parameter.name, at: { top: event.clientY, left: event.clientX } });
                }}
                // Leaving the field keeps what ↑ / ↓ left in it now.
                onBlur={() => queue.flush(parameter.name)}
                sx={{
                  pl: 0.75,
                  pr: 0.25,
                  py: 0.5,
                  borderRadius: 1.5,
                  transition: "background-color 150ms",
                  animation: `${appear} 180ms ease-out`,
                  "@media (prefers-reduced-motion: reduce)": { animation: "none", transition: "none" },
                  "&:hover, &:focus-within": { bgcolor: "action.hover" },
                  "& .parameter-more": { opacity: 0, transition: "opacity 150ms" },
                  "&:hover .parameter-more, &:focus-within .parameter-more, & .parameter-more[aria-expanded]": {
                    opacity: 1,
                  },
                  "@media (hover: none)": { "& .parameter-more": { opacity: 1 } },
                }}
              >
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography
                    variant="body2"
                    noWrap
                    title={parameter.name}
                    sx={{ fontFamily: "monospace", fontWeight: 600, fontSize: "0.8rem" }}
                  >
                    {parameter.name}
                  </Typography>
                  <Tooltip title={usedBy.join(", ")} disableHoverListener={!usedBy.length}>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      noWrap
                      // With a list of what uses it, it's reached by keyboard too, and reads the list out.
                      {...(usedBy.length
                        ? { tabIndex: 0, role: "note", "aria-label": `${usedText}: ${usedBy.join(", ")}` }
                        : {})}
                      sx={{
                        display: "block",
                        borderRadius: 0.5,
                        "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 1 },
                      }}
                    >
                      {usedText}
                    </Typography>
                  </Tooltip>
                </Box>
                <Box sx={{ width: 118, flexShrink: 0 }}>
                  <NumberField
                    label={parameter.name}
                    labelHidden
                    // A field made while a value is waiting or on its way, as pinning makes one, starts from that.
                    value={queue.held(parameter.name) ?? parameter.value}
                    step={1}
                    // Moved with the panel, what was typed goes at once, before an undo can come between; gone with its
                    // parameter, as an assistant deleting it takes it, nothing's kept to set it again.
                    onUnmountEdit={(keep) => {
                      if (!present.current.has(parameter.name)) return;
                      keep();
                      queue.flush(parameter.name);
                    }}
                    onCommit={(next) => queue.later(parameter.name, next, parameter.value)}
                    // Put back, the field drops what ↑ / ↓ left waiting and shows what's still to come.
                    onPutBack={() => {
                      queue.drop(parameter.name);
                      return queue.held(parameter.name) ?? parameter.value;
                    }}
                    adornment={
                      <UnitButton
                        label={t("studio.parameters.unitOf", { name: parameter.name })}
                        // A unit still on its way is the one shown, and the one a choice is weighed against.
                        value={queue.unitHeld(parameter.name) ?? parameter.unit ?? "mm"}
                        // The number stays as it is: switching mm to in makes it that many inches, as retyping it
                        // would.
                        onChange={(unit) => queue.unit(parameter.name, unit, parameter.value)}
                      />
                    }
                  />
                </Box>
                <Tooltip title={moreLabel}>
                  <IconButton
                    className="parameter-more"
                    size="small"
                    aria-label={moreLabel}
                    aria-haspopup="menu"
                    aria-expanded={menu?.name === parameter.name || undefined}
                    onClick={(event) => setMenu({ name: parameter.name, at: event.currentTarget })}
                    sx={{ p: 0.25 }}
                  >
                    <MoreVertIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Stack>
            );
          })}
        </Stack>
      ) : (
        !adding && (
          <Typography variant="body2" color="text.secondary" sx={{ px: 0.75, py: 1 }}>
            {t("studio.parameters.none")}
          </Typography>
        )
      )}
      {adding ? (
        <AddRow names={parameters.map((parameter) => parameter.name)} run={run} draft={draft} onDraft={onDraft} />
      ) : (
        <Button
          size="small"
          startIcon={<AddRoundedIcon />}
          onClick={() => onDraft(EMPTY_PARAMETER_DRAFT)}
          sx={{ mt: 0.5, ml: 0.25 }}
        >
          {t("studio.parameters.add")}
        </Button>
      )}
      <Menu
        open={Boolean(menu)}
        onClose={() => setMenu(null)}
        {...(menu && !(menu.at instanceof HTMLElement)
          ? { anchorReference: "anchorPosition" as const, anchorPosition: menu.at }
          : { anchorEl: menu?.at instanceof HTMLElement ? menu.at : null })}
      >
        {menuParameter && (
          // One a formula uses can't go: what uses it is said under it.
          <MenuItem
            disabled={menuUses.length > 0}
            onClick={() => {
              setMenu(null);
              // Nothing left waiting to set it again once it's gone.
              queue.drop(menuParameter.name);
              void run("delete_parameter", { name: menuParameter.name });
            }}
          >
            <ListItemIcon>
              <DeleteOutlineIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText
              primary={t("studio.parameters.delete", { name: menuParameter.name })}
              secondary={menuUses.length ? t("studio.parameters.inUse") : undefined}
              slotProps={{ secondary: { sx: { whiteSpace: "normal", maxWidth: 220 } } }}
            />
          </MenuItem>
        )}
      </Menu>
    </Box>
  );
}

/** A unit at the end of a value's field, opening a short menu of the others. */
function UnitButton({
  label,
  value,
  onChange,
}: {
  label: string;
  value: ParameterUnit;
  onChange: (unit: ParameterUnit) => void;
}) {
  const { t } = useTranslation("app");
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const name = (unit: ParameterUnit) => (unit === "deg" ? "°" : unit === "none" ? t("studio.parameters.noUnit") : unit);
  return (
    <>
      <Tooltip title={label}>
        <ButtonBase
          aria-label={`${label}: ${name(value)}`}
          aria-haspopup="menu"
          aria-expanded={Boolean(anchor) || undefined}
          onClick={(event) => setAnchor(event.currentTarget)}
          sx={{
            alignSelf: "stretch",
            pl: 0.75,
            pr: 0.25,
            ml: 0.5,
            borderLeft: 1,
            borderColor: "divider",
            borderRadius: 1,
            fontSize: "0.75rem",
            color: "text.secondary",
            whiteSpace: "nowrap",
            "&:hover, &:focus-visible": { color: "text.primary", bgcolor: "action.hover" },
          }}
        >
          {value === "none" ? "–" : name(value)}
          <ArrowDropDownIcon sx={{ fontSize: 16 }} />
        </ButtonBase>
      </Tooltip>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {PARAMETER_UNITS.map((unit) => (
          <MenuItem
            key={unit}
            dense
            selected={unit === value}
            onClick={() => {
              setAnchor(null);
              if (unit !== value) onChange(unit);
            }}
          >
            <ListItemIcon>{unit === value && <CheckRoundedIcon fontSize="small" />}</ListItemIcon>
            <ListItemText>{name(unit)}</ListItemText>
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

/** A new parameter's name, value and unit, added on Enter or its button. */
function AddRow({
  names,
  run,
  draft,
  onDraft,
}: {
  names: string[];
  run: RunCommand;
  draft: ParameterDraft;
  onDraft: React.Dispatch<React.SetStateAction<ParameterDraft | null>>;
}) {
  const { t } = useTranslation("app");
  const designUnits = useDesignUnits();
  const nameField = useRef<HTMLInputElement>(null);
  const edit = (change: Partial<ParameterDraft>) => onDraft((now) => now && { ...now, ...change });
  const onDone = () => onDraft(null);
  const { name, value, unit } = draft;
  const newUnit = unit ?? designUnits;
  const typed = Number(value.replace(",", "."));
  const nameProblem = (() => {
    if (!name) return null;
    if (names.includes(name)) return t("studio.parameters.taken");
    try {
      checkParameterName(name);
      return null;
    } catch {
      return t("studio.parameters.badName");
    }
  })();
  const canAdd = Boolean(name) && !nameProblem && value.trim() !== "" && Number.isFinite(typed);
  const add = async () => {
    if (!canAdd) return;
    const sent = draft;
    if ((await run("set_parameter", { name, value: typed, unit: newUnit })) === null) return;
    // Emptied for the next one, unless that's already being typed: each change makes the draft anew.
    onDraft((now) => (now === sent ? EMPTY_PARAMETER_DRAFT : now));
  };
  // Opened, or emptied by an add, it's ready for a name; a draft brought along by the panel moving keeps its place.
  useEffect(() => {
    if (draft === EMPTY_PARAMETER_DRAFT) nameField.current?.focus();
  }, [draft]);
  const keys = (event: React.KeyboardEvent) => {
    // The fields' own keys only: the unit button and its menu are inside the value field for React. None while an IME
    // is composing either: its Enter confirms what it writes.
    if (!(event.target instanceof HTMLInputElement) || event.nativeEvent.isComposing) return;
    if (event.key === "Enter") void add();
    if (event.key === "Escape") {
      event.stopPropagation();
      onDone();
    }
  };
  return (
    <Stack
      spacing={1}
      sx={{
        mt: 1,
        p: 1,
        borderRadius: 1.5,
        border: 1,
        borderColor: "divider",
        animation: `${appear} 180ms ease-out`,
        "@media (prefers-reduced-motion: reduce)": { animation: "none" },
      }}
    >
      <TextField
        inputRef={nameField}
        size="small"
        label={t("studio.parameters.name")}
        placeholder={t("studio.parameters.namePlaceholder")}
        value={name}
        onChange={(event) => edit({ name: event.target.value.trim() })}
        onKeyDown={keys}
        error={Boolean(nameProblem)}
        helperText={nameProblem ?? undefined}
        slotProps={{
          htmlInput: { maxLength: PARAMETER_NAME_LENGTH, spellCheck: false, style: { fontFamily: "monospace" } },
          inputLabel: { shrink: true },
        }}
        sx={{ "& input": { py: 0.75, fontSize: "0.85rem" } }}
      />
      <Stack direction="row" spacing={0.5} alignItems="center">
        <TextField
          size="small"
          label={t("studio.parameters.value")}
          placeholder="2"
          value={value}
          onChange={(event) => edit({ value: event.target.value })}
          onKeyDown={keys}
          slotProps={{
            htmlInput: { inputMode: "decimal" },
            inputLabel: { shrink: true },
            input: {
              sx: { pr: 0.25 },
              endAdornment: (
                <UnitButton
                  label={t("studio.parameters.unit")}
                  value={newUnit}
                  onChange={(next) => edit({ unit: next })}
                />
              ),
            },
          }}
          sx={{ flex: 1, "& input": { py: 0.75, fontSize: "0.85rem" } }}
        />
        <Tooltip title={t("studio.parameters.add")}>
          <span>
            <IconButton
              color="primary"
              size="small"
              aria-label={t("studio.parameters.add")}
              disabled={!canAdd}
              onClick={() => void add()}
            >
              <CheckRoundedIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title={t("cancel", { ns: "common" })}>
          <IconButton size="small" aria-label={t("cancel", { ns: "common" })} onClick={onDone}>
            <CloseRoundedIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Stack>
    </Stack>
  );
}
