import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Autocomplete from "@mui/material/Autocomplete";
import Box from "@mui/material/Box";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { printersApi, type PrinterCatalogue, type PrinterSummary, type UserPrinter } from "../../api/printers";
import PrinterPicture from "./PrinterPicture";
import {
  MINE,
  matchesPrinter,
  nextPrinterInput,
  printerOptions,
  RECORD_TEXT_MAX,
  type PrinterChoice,
  type PrinterOption,
} from "./printerChoice";

type Props = {
  value: PrinterChoice | null;
  onChange: (value: PrinterChoice | null) => void;
  /** The user's printers, listed first. */
  mine: UserPrinter[];
  label: string;
  disabled?: boolean;
};

function Picture({ printer, size }: { printer: PrinterSummary; size: number }) {
  return (
    <Box
      sx={{
        width: size,
        height: size,
        flex: "none",
        borderRadius: "6px",
        bgcolor: "common.white",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <PrinterPicture printer={printer} size={size} />
    </Box>
  );
}

/** Any printer of the catalogue, the user's own first, found by typing; a name it doesn't know is kept as typed. */
export default function PrinterPicker({ value, onChange, mine, label, disabled }: Props) {
  const { t } = useTranslation("models");
  const [catalogue, setCatalogue] = useState<PrinterCatalogue | null>(null);
  const [input, setInput] = useState(value?.name ?? "");
  useEffect(() => {
    let active = true;
    printersApi
      .catalogue()
      .then((read) => active && setCatalogue(read))
      // Their own printers are still there to pick, and any other can be typed.
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  // A choice made outside (the preselected printer arriving) shows in the field; one typed here keeps its spaces.
  useEffect(() => {
    const name = value?.name ?? "";
    setInput((current) => (current.trim() === name ? current : name));
  }, [value?.name]);

  const options = useMemo(() => printerOptions(catalogue, mine), [catalogue, mine]);
  const selected = value?.id ? (options.find((option) => option.printer.id === value.id) ?? null) : null;

  return (
    <Autocomplete<PrinterOption, false, false, true>
      freeSolo
      clearText={t("printRecord.clearPrinter")}
      options={options}
      value={selected ?? (value?.name || null)}
      inputValue={input}
      disabled={disabled}
      groupBy={(option) => (option.group === MINE ? t("printRecord.yourPrinters") : option.group)}
      getOptionLabel={(option) => (typeof option === "string" ? option : option.name)}
      isOptionEqualToValue={(option, current) =>
        typeof current !== "string" && option.printer.id === current.printer.id
      }
      filterOptions={(all, state) => all.filter((option) => matchesPrinter(option.name, state.inputValue))}
      onChange={(_, next) => {
        if (next === null) onChange(null);
        else if (typeof next === "string") onChange(next.trim() ? { id: null, name: next.trim() } : null);
        else onChange({ id: next.printer.id, name: next.name });
      }}
      onInputChange={(_, text, reason) => {
        setInput((current) => nextPrinterInput(current, text, reason));
        // Typing names a printer of its own; picking one from the list arrives through onChange.
        if (reason === "input") onChange(text.trim() ? { id: null, name: text.trim() } : null);
      }}
      renderOption={(props, option) => {
        const { key: _key, ...rest } = props as typeof props & { key?: string };
        return (
          <Box component="li" key={option.printer.id} {...rest} sx={{ gap: 1.25 }}>
            <Picture printer={option.printer} size={30} />
            <Box sx={{ flex: 1, minWidth: 0 }}>{option.name}</Box>
            {option.nozzle && (
              <Typography variant="caption" color="text.secondary">
                {t("printRecord.nozzle", { size: option.nozzle })}
              </Typography>
            )}
          </Box>
        );
      }}
      renderInput={(params) => (
        <TextField
          {...params}
          label={label}
          placeholder={t("printRecord.printerSearch")}
          inputProps={{ ...params.inputProps, maxLength: RECORD_TEXT_MAX }}
          InputProps={{
            ...params.InputProps,
            startAdornment: selected ? (
              <Box sx={{ ml: 0.5, mr: 0.5, display: "flex" }}>
                <Picture printer={selected.printer} size={26} />
              </Box>
            ) : undefined,
          }}
        />
      )}
    />
  );
}
