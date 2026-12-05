import { useEffect, useRef, useState } from "react";
import type React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import AddIcon from "@mui/icons-material/Add";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import Segmented from "../../components/controls/Segmented";
import FontField from "../../components/customizer/FontField";
import type { EdgeTreatment, Vec3 } from "../../studio/document";
import { MM_PER } from "../../studio/expressions";
import { fontName, STUDIO_FONTS, type StudioFontId } from "../../studio/text";
import { FIELD_DIGITS, typedLength, useDesignUnits } from "./units";

// The fields Studio's panels share: a number kept on Enter or leaving it (each change is a command), one that takes
// every valid number as it's typed (a tool's preview follows it), a text's font and a sweep's path.

const parsePlain = (text: string) => (/^\s*$/.test(text) ? Number.NaN : Number(text.replace(",", ".")));

/**
 * The number a field's text stands for. A text the field showed for a number it held, the first that matches in
 * `shown`, stands for that number: shown rounded, as a step of ↑ / ↓ or a length in inches can be, it would come back a
 * hair off. Anything else is read as typed.
 */
export function fieldNumber(
  text: string,
  shown: { text: string; value: number }[],
  parse: (typed: string) => number,
): number {
  return shown.find((each) => each.text === text)?.value ?? parse(text);
}

/**
 * Kept on Enter or on leaving the field; Escape, or something that isn't a number, puts it back. Where `onExpression`
 * is given, "=" and a formula over the design's parameters makes the number follow it: the field's name then has ƒx
 * after it, and the field shows the formula while it's being edited.
 *
 * A length (`unit` "mm", as every caller gives one) shows and takes the design's units, as CAD's fields do, its value
 * staying in mm: a bare number is in the design's units, and one typed with a unit (2 in, 5 mm, 3") is in that.
 */
export function NumberField({
  label,
  value,
  unit,
  onCommit,
  validate,
  live,
  disabled,
  expression,
  onExpression,
  fixedUnit,
  step,
  adornment,
  labelHidden,
  onPutBack,
  onUnmountEdit,
}: {
  label: string;
  value: number;
  unit?: string;
  /** Shown and typed in `unit` whatever the design's units, as a slicer's millimetres are. */
  fixedUnit?: boolean;
  onCommit: (value: number) => void;
  /** Rejects a numeric value before committing it, restoring the current value on blur. */
  validate?: (value: number) => boolean;
  /** Every valid number as it's typed, for a preview. */
  live?: boolean;
  disabled?: boolean;
  /** The formula the number follows, if it does. */
  expression?: string;
  onExpression?: (expression: string) => void;
  /** ↑ and ↓ add or take this much, each press handed to onCommit (Shift ×10, Alt ×0.1). */
  step?: number;
  /** In place of the unit at the field's end, such as a menu to change it. */
  adornment?: React.ReactNode;
  /** Read out, but not drawn: for a row whose name says what the field is. */
  labelHidden?: boolean;
  /** Told when Escape or something that isn't a number puts the field back, such as to forget a step still waiting;
   *  gives the number to show then, in place of `value`. */
  onPutBack?: () => number;
  /** Taken away while it's being edited, as a panel moving elsewhere can take it without a blur (Firefox sends none
   *  then): given `keep`, which keeps what was typed as leaving it would. Without this, nothing typed is kept. */
  onUnmountEdit?: (keep: () => void) => void;
}) {
  const { t } = useTranslation("app");
  const units = useDesignUnits();
  const length = unit === "mm" && !fixedUnit;
  const shownUnit = length ? units : unit;
  const show = (mm: number) =>
    length ? String(Number((mm / MM_PER[units]).toFixed(FIELD_DIGITS[units])) + 0) : String(Number(mm.toFixed(3)) + 0);
  const parse = (typed: string) => (length ? typedLength(typed, units) : parsePlain(typed));
  const valid = (number: number) => Number.isFinite(number) && (validate?.(number) ?? true);
  const [text, setText] = useState(show(value));
  const [editing, setEditing] = useState(false);
  // What the last ↑ / ↓ left in the field, unrounded, until it's typed over; and whether a step went to onCommit since
  // the field was last left, so leaving it hands on what it ends with even when that's back where it started.
  const stepped = useRef<{ text: string; value: number } | null>(null);
  const stepsSent = useRef(false);
  const shown = () => [...(stepped.current ? [stepped.current] : []), { text: show(value), value }];
  // Typed over, its text is read as typed: "1.234" typed over 1.2345 shown rounded is 1.234. Otherwise it stands
  // for the number it was shown for.
  const typedOver = useRef(false);
  const read = () => fieldNumber(text.trim(), typedOver.current ? [] : shown(), parse);
  useEffect(() => {
    // While typing a live field, "1." is still 1: only an outside change rewrites it, and what its text stood for.
    if (editing) return;
    stepped.current = null;
    typedOver.current = false;
    setText(show(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, units]);
  // Put back, it shows `onPutBack`'s number, rounded as ever; leaving it then reads that text as the exact number.
  const putBack = () => {
    const back = onPutBack?.() ?? value;
    stepped.current = { text: show(back), value: back };
    stepsSent.current = false;
    typedOver.current = false;
    return back;
  };
  const formula = onExpression !== undefined && text.trim().startsWith("=");
  const commit = () => {
    setEditing(false);
    if (formula) {
      const typed = text.trim().slice(1).trim();
      if (typed && typed !== expression) onExpression!(typed);
      return setText(show(value));
    }
    const next = read();
    typedOver.current = false;
    const afterSteps = stepsSent.current;
    stepped.current = null;
    stepsSent.current = false;
    if (next === value && !afterSteps) return setText(show(value));
    if (!valid(next)) return setText(show(putBack()));
    onCommit(next);
    setText(show(next));
  };
  // What leaving it would keep, while it's being edited, for its going to keep too.
  const onGone = useRef<(() => void) | null>(null);
  useEffect(() => {
    onGone.current = editing && onUnmountEdit ? () => onUnmountEdit(commit) : null;
  });
  useEffect(() => () => onGone.current?.(), []);
  const follows = expression !== undefined && !editing;
  // A narrow field has no room for a mark beside its number: ƒx goes by its name, the formula in a tooltip.
  return (
    <Tooltip title={follows ? t("studio.parameters.follows", { expression }) : ""} placement="top">
      <TextField
        disabled={disabled}
        size="small"
        label={
          labelHidden ? undefined : follows ? (
            <>
              {label}{" "}
              <Box component="span" sx={{ fontStyle: "italic", fontWeight: 700, color: "primary.main" }}>
                ƒx
              </Box>
            </>
          ) : (
            label
          )
        }
        value={text}
        onFocus={() => {
          setEditing(true);
          typedOver.current = false;
          if (expression !== undefined) setText(`=${expression}`);
        }}
        onChange={(event) => {
          stepped.current = null;
          typedOver.current = true;
          setText(event.target.value);
          const next = parse(event.target.value);
          if (live && !event.target.value.trim().startsWith("=") && valid(next) && next !== value) onCommit(next);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          // Only the number's own keys: a menu opened from the field's end, such as a unit's, is inside it for React.
          // None while an IME is composing either: its keys pick and confirm what it writes.
          if (!(event.target instanceof HTMLInputElement) || event.nativeEvent.isComposing) return;
          if (step && (event.key === "ArrowUp" || event.key === "ArrowDown") && !formula) {
            event.preventDefault();
            const from = read();
            const by = step * (event.shiftKey ? 10 : event.altKey ? 0.1 : 1) * (event.key === "ArrowUp" ? 1 : -1);
            // Rounded, so 0.1 + 0.2 doesn't come back as 0.30000000000000004.
            const next = Number(((Number.isFinite(from) ? from : value) + by).toFixed(6));
            if (!valid(next)) return;
            stepped.current = { text: show(next), value: next };
            stepsSent.current = true;
            typedOver.current = false;
            setText(show(next));
            onCommit(next);
            return;
          }
          if (event.key === "Enter") (event.target as HTMLInputElement).blur();
          if (event.key === "Escape") {
            const back = putBack();
            setText(expression !== undefined ? `=${expression}` : show(back));
            event.stopPropagation();
          }
        }}
        slotProps={{
          htmlInput: {
            inputMode: onExpression ? "text" : "decimal",
            "aria-label": `${shownUnit ? `${label} (${shownUnit})` : label}${expression !== undefined ? `, = ${expression}` : ""}`,
          },
          input: {
            endAdornment:
              adornment ?? (shownUnit ? <InputAdornment position="end">{shownUnit}</InputAdornment> : undefined),
            sx: adornment ? { pr: 0.25 } : shownUnit ? { pr: 1 } : undefined,
          },
          inputLabel: { shrink: true },
        }}
        sx={{ "& input": { py: 0.75, fontSize: "0.85rem" } }}
      />
    </Tooltip>
  );
}

/** An edge left sharp, rounded or bevelled, and how much. */
export function EdgeTreatmentField({
  label,
  value,
  onChange,
  live,
}: {
  label: string;
  value: EdgeTreatment | null | undefined;
  onChange: (value: EdgeTreatment | null) => void;
  live?: boolean;
}) {
  const { t } = useTranslation("app");
  const kind = value?.type ?? "none";
  return (
    <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 96px", gap: 1, alignItems: "end" }}>
      <Box>
        <Box component="span" sx={{ display: "block", fontSize: "0.75rem", color: "text.secondary", mb: 0.5 }}>
          {label}
        </Box>
        <Segmented
          fullWidth
          label={label}
          value={kind}
          options={(["none", "fillet", "chamfer"] as const).map((each) => ({
            value: each,
            label: t(`studio.edges.${each}`),
          }))}
          onChange={(each) => onChange(each === "none" ? null : { type: each, size: value?.size ?? 1 })}
        />
      </Box>
      {value && (
        <NumberField
          live={live}
          label={value.type === "fillet" ? t("studio.edges.radius") : t("studio.edges.distance")}
          value={value.size}
          unit="mm"
          onCommit={(size) => size > 0 && onChange({ ...value, size })}
        />
      )}
    </Box>
  );
}

/** Most points a sweep's path takes, as the sweep command does. */
const PATH_POINTS = 500;

/** A sweep's path, its points in the world in mm: each edited where it is, one added 10 mm above the last. */
export function PathPointsField({
  path,
  onChange,
  live,
}: {
  path: Vec3[];
  onChange: (path: Vec3[]) => void;
  live?: boolean;
}) {
  const { t } = useTranslation("app");
  return (
    <Stack spacing={0.75}>
      <Typography variant="caption" color="text.secondary">
        {t("studio.ops.sweep.path")}
      </Typography>
      {path.map((point, index) => (
        // A path's points have no ids: they're edited where they are.
        // oxlint-disable-next-line react/no-array-index-key
        <Stack key={index} direction="row" spacing={0.5} alignItems="center">
          {(["X", "Y", "Z"] as const).map((axis, i) => (
            <NumberField
              key={axis}
              live={live}
              label={axis}
              unit="mm"
              value={point[i]}
              onCommit={(value) =>
                onChange(
                  path.map((each, j) =>
                    j === index ? (each.map((coordinate, k) => (k === i ? value : coordinate)) as Vec3) : each,
                  ),
                )
              }
            />
          ))}
          <IconButton
            size="small"
            aria-label={t("studio.ops.sweep.removePoint", { number: index + 1 })}
            disabled={path.length <= 2}
            onClick={() => onChange(path.filter((_, j) => j !== index))}
          >
            <CloseRoundedIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </Stack>
      ))}
      <Button
        size="small"
        startIcon={<AddIcon />}
        disabled={path.length >= PATH_POINTS}
        onClick={() => {
          const last = path[path.length - 1];
          onChange([...path, [last[0], last[1], last[2] + 10]]);
        }}
        sx={{ alignSelf: "flex-start" }}
      >
        {t("studio.ops.sweep.addPoint")}
      </Button>
    </Stack>
  );
}

/** A text shape's font, from the ones Thingport carries, each name drawn in its own face. */
export function StudioFontField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: StudioFontId;
  onChange: (font: StudioFontId) => void;
}) {
  return (
    <FontField
      name={label}
      label={label}
      value={fontName(value)}
      onChange={(name) => {
        const font = STUDIO_FONTS.find((each) => each.name === name);
        if (font) onChange(font.id);
      }}
    />
  );
}
