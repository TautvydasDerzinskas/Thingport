import { useEffect, useMemo, useRef, useState } from "react";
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
import { featureLabel } from "./labels";
import type { RunCommand } from "./useStudioDesign";
import { useDesignUnits } from "./units";

// The design's parameters, in a panel narrow enough to sit beside the view: named numbers its sizes can follow as
// formulas, each with its unit as in CAD (a length, an angle or none). Changing one works every formula that uses it
// out again, as set_parameter does for an assistant.

const appear = keyframes`from { opacity: 0; transform: translateY(-4px); }`;
/** How long a run of ↑ / ↓ presses waits for the next before it's kept, as one change to undo. */
const NUDGE_WAIT_MS = 300;

type Props = {
  doc: StudioDocument | null;
  run: RunCommand;
};

export default function ParametersPanel({ doc, run }: Props) {
  const { t } = useTranslation("app");
  const parameters = doc?.parameters ?? [];
  const [adding, setAdding] = useState(false);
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

  // A value waiting to be kept, by parameter: held ↑ / ↓ would otherwise send a change, and leave a step to undo, for
  // every repeat of the key. Leaving the field keeps it at once.
  const [waiting] = useState(() => new Map<string, { value: number; timer: number }>());
  const runRef = useRef(run);
  useEffect(() => {
    runRef.current = run;
  });
  const send = (name: string) => {
    const entry = waiting.get(name);
    if (!entry) return;
    window.clearTimeout(entry.timer);
    waiting.delete(name);
    void runRef.current("set_parameter", { name, value: entry.value });
  };
  const keepLater = (name: string, value: number) => {
    const was = waiting.get(name);
    if (was) window.clearTimeout(was.timer);
    waiting.set(name, { value, timer: window.setTimeout(() => send(name), NUDGE_WAIT_MS) });
  };
  const drop = (name: string) => {
    const entry = waiting.get(name);
    if (entry) window.clearTimeout(entry.timer);
    waiting.delete(name);
  };
  useEffect(
    // Whatever closes it takes the focus first, which kept what was waiting; anything left was for a design that's gone.
    () => () => {
      for (const entry of waiting.values()) window.clearTimeout(entry.timer);
      waiting.clear();
    },
    [waiting],
  );

  const menuParameter = menu && parameters.find((parameter) => parameter.name === menu.name);
  const menuUses = menu ? (uses.get(menu.name) ?? []) : [];

  return (
    <Box sx={{ p: 1, pt: 0.75 }}>
      {parameters.length ? (
        <Stack component="ul" spacing={0.25} sx={{ listStyle: "none", m: 0, p: 0 }}>
          {parameters.map((parameter) => {
            const usedBy = uses.get(parameter.name) ?? [];
            const moreLabel = t("studio.parameters.more", { name: parameter.name });
            return (
              <Stack
                component="li"
                key={parameter.name}
                direction="row"
                alignItems="center"
                spacing={0.75}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenu({ name: parameter.name, at: { top: event.clientY, left: event.clientX } });
                }}
                // Leaving the field keeps what ↑ / ↓ left in it now; Escape, which puts the field back, drops it.
                onBlur={() => send(parameter.name)}
                onKeyDownCapture={(event) => event.key === "Escape" && drop(parameter.name)}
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
                    <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>
                      {usedBy.length
                        ? t("studio.parameters.uses", { count: usedBy.length })
                        : t("studio.parameters.unused")}
                    </Typography>
                  </Tooltip>
                </Box>
                <Box sx={{ width: 118, flexShrink: 0 }}>
                  <NumberField
                    label={parameter.name}
                    labelHidden
                    value={parameter.value}
                    step={1}
                    onCommit={(next) => keepLater(parameter.name, next)}
                    adornment={
                      <UnitButton
                        label={t("studio.parameters.unitOf", { name: parameter.name })}
                        value={parameter.unit ?? "mm"}
                        // The number stays as it is: switching mm to in makes it that many inches, as retyping it
                        // would.
                        onChange={(unit) =>
                          void run("set_parameter", { name: parameter.name, value: parameter.value, unit })
                        }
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
        <AddRow names={parameters.map((parameter) => parameter.name)} run={run} onDone={() => setAdding(false)} />
      ) : (
        <Button size="small" startIcon={<AddRoundedIcon />} onClick={() => setAdding(true)} sx={{ mt: 0.5, ml: 0.25 }}>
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
function AddRow({ names, run, onDone }: { names: string[]; run: RunCommand; onDone: () => void }) {
  const { t } = useTranslation("app");
  const designUnits = useDesignUnits();
  const nameField = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  // A new parameter starts in the design's units.
  const [unit, setUnit] = useState<ParameterUnit | null>(null);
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
    if ((await run("set_parameter", { name, value: typed, unit: newUnit })) === null) return;
    setName("");
    setValue("");
    setUnit(null);
    // Ready for the next one.
    nameField.current?.focus();
  };
  // Opened to type a name in.
  useEffect(() => nameField.current?.focus(), []);
  const keys = (event: React.KeyboardEvent) => {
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
        placeholder="clearance"
        value={name}
        onChange={(event) => setName(event.target.value.trim())}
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
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={keys}
          slotProps={{
            htmlInput: { inputMode: "decimal" },
            inputLabel: { shrink: true },
            input: {
              sx: { pr: 0.25 },
              endAdornment: <UnitButton label={t("studio.parameters.unit")} value={newUnit} onChange={setUnit} />,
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
