import { useTranslation } from "react-i18next";
import IconButton from "@mui/material/IconButton";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import AddIcon from "@mui/icons-material/Add";
import RemoveIcon from "@mui/icons-material/Remove";
import { copiesFrom, MAX_COPIES } from "./printRecordHistory";

type Props = {
  /** The copies as typed, kept so "1.5" or "1000" stays invalid rather than turning into another number. */
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
};

/** A print record's copies: typed, or stepped by one between 1 and MAX_COPIES with − and +. */
export default function PrintCopiesField({ value, onChange, disabled }: Props) {
  const { t } = useTranslation("models");
  const count = copiesFrom(value);
  const step = (by: number) => onChange(String(Math.min(MAX_COPIES, Math.max(1, (count ?? 1) + by))));
  const stepper = (by: number, label: string, blocked: boolean) => (
    <Tooltip title={label}>
      {/* A disabled button hears no pointer: the span holds the tooltip. */}
      <span style={{ display: "inline-flex" }}>
        <IconButton
          size="small"
          edge={by < 0 ? "start" : "end"}
          aria-label={label}
          disabled={disabled || blocked}
          onClick={() => step(by)}
        >
          {by < 0 ? <RemoveIcon fontSize="small" /> : <AddIcon fontSize="small" />}
        </IconButton>
      </span>
    </Tooltip>
  );
  return (
    <TextField
      required
      label={t("printRecord.copies")}
      value={value}
      onChange={(e) => onChange(e.target.value.slice(0, 10))}
      error={count === null}
      disabled={disabled}
      sx={{ width: 150, flex: "none" }}
      inputProps={{
        inputMode: "numeric",
        style: { textAlign: "center" },
        "aria-label": t("printRecord.copies"),
      }}
      InputProps={{
        startAdornment: stepper(-1, t("printRecord.fewer"), (count ?? 1) <= 1),
        endAdornment: stepper(1, t("printRecord.more"), (count ?? 0) >= MAX_COPIES),
      }}
    />
  );
}
