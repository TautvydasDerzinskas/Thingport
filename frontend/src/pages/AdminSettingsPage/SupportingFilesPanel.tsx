import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import Link from "@mui/material/Link";
import Stack from "@mui/material/Stack";
import Switch from "@mui/material/Switch";
import Typography from "@mui/material/Typography";
import { alpha } from "@mui/material/styles";
import type { SupportingFilter } from "../../api/admin";
import HelpTip from "../../components/HelpTip";
import { formatFileSize } from "../../utils/fileSize";
import type { SupportingCleanupState } from "./useSupportingCleanup";

// The people the dry run names; the rest are one line.
const PEOPLE_SHOWN = 3;

const appear = {
  animation: "supporting-panel-in 200ms ease-out",
  "@keyframes supporting-panel-in": {
    from: { opacity: 0, transform: "translateY(-4px)" },
    to: { opacity: 1, transform: "none" },
  },
  "@media (prefers-reduced-motion: reduce)": { animation: "none" },
} as const;

function ChipLabel({ name, size }: { name: string; size: number }) {
  return (
    <>
      {name}
      <Box component="span" sx={{ ml: 0.75, opacity: 0.75 }}>
        {formatFileSize(size)}
      </Box>
    </>
  );
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary" sx={{ minWidth: 56, pt: 0.5, flexShrink: 0 }}>
      {children}
    </Typography>
  );
}

/** Under Free up space's "Supporting files" (mock 6A): kind chips, the picked kinds' format chips, "only kept from
 *  imports", and the dry run, by person. */
export default function SupportingFilesPanel({
  onShowFiles,
  state,
  disabled,
}: {
  state: SupportingCleanupState;
  disabled: boolean;
  /** Lists the files the dry run would delete, in the storage browser. */
  onShowFiles?: (filter: SupportingFilter) => void;
}) {
  const { t, i18n } = useTranslation("app");
  const number = (value: number) => value.toLocaleString(i18n.language);
  const { overview } = state;
  const kindName = (kind: string, label: string) =>
    t(`adminSettings.freeSpace.supporting.kinds.${kind}`, { defaultValue: label });
  const run = overview?.run;
  const shown = run?.people.slice(0, PEOPLE_SHOWN) ?? [];
  const rest = run?.people.slice(PEOPLE_SHOWN) ?? [];
  const restSum = rest.reduce((sum, each) => ({ files: sum.files + each.files, bytes: sum.bytes + each.bytes }), {
    files: 0,
    bytes: 0,
  });
  const picking = state.kinds.length > 0 && state.formats.some((format) => format.on);

  return (
    <Stack spacing={1.25} sx={appear}>
      <Stack direction="row" spacing={1} alignItems="flex-start">
        <FieldLabel>{t("adminSettings.freeSpace.supporting.kind")}</FieldLabel>
        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
          {overview?.kinds.map((each) => {
            const picked = state.kinds.includes(each.kind);
            return (
              <Chip
                key={each.kind}
                size="small"
                label={<ChipLabel name={kindName(each.kind, each.label)} size={each.bytes} />}
                color={picked ? "primary" : "default"}
                variant={picked ? "filled" : "outlined"}
                aria-pressed={picked}
                disabled={disabled}
                onClick={() => state.toggleKind(each.kind)}
              />
            );
          })}
          {overview && !overview.kinds.length && (
            <Typography variant="body2" color="text.secondary">
              {t("adminSettings.freeSpace.supporting.none")}
            </Typography>
          )}
        </Box>
      </Stack>
      {state.formats.length > 0 && (
        <Stack direction="row" spacing={1} alignItems="flex-start" sx={appear}>
          <FieldLabel>{t("adminSettings.freeSpace.supporting.format")}</FieldLabel>
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
            {state.formats.map((each) => (
              <Chip
                key={each.format || "none"}
                size="small"
                label={
                  <ChipLabel
                    name={each.format || t("adminSettings.freeSpace.supporting.noExtension")}
                    size={each.bytes}
                  />
                }
                color={each.on ? "primary" : "default"}
                variant={each.on ? "filled" : "outlined"}
                aria-pressed={each.on}
                disabled={disabled}
                onClick={() => state.toggleFormat(each.format)}
                sx={{ fontFamily: each.format ? "monospace" : undefined }}
              />
            ))}
          </Box>
        </Stack>
      )}
      <Stack direction="row" spacing={1} alignItems="center">
        <Switch
          size="small"
          checked={state.importedOnly}
          disabled={disabled}
          onChange={(event) => state.setImportedOnly(event.target.checked)}
          slotProps={{ input: { "aria-label": t("adminSettings.freeSpace.supporting.importedOnly") } }}
        />
        <Box>
          <Typography variant="body2" component="div" sx={{ display: "flex", alignItems: "center" }}>
            {t("adminSettings.freeSpace.supporting.importedOnly")}
            <HelpTip text={t("adminSettings.freeSpace.supporting.importedOnlyHelp")} />
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {t(
              state.importedOnly
                ? "adminSettings.freeSpace.supporting.addedStay"
                : "adminSettings.freeSpace.supporting.addedGo",
            )}
          </Typography>
        </Box>
      </Stack>
      {state.failed ? (
        <Typography variant="body2" color="error" role="alert">
          {t("adminSettings.freeSpace.supporting.loadFailed")}
        </Typography>
      ) : !picking ? (
        <Typography variant="body2" color="text.secondary">
          {t("adminSettings.freeSpace.supporting.pick")}
        </Typography>
      ) : (
        run && (
          <Box
            aria-live="polite"
            aria-busy={!state.current}
            sx={{
              p: 1.25,
              borderRadius: 1.5,
              bgcolor: (theme) => alpha(theme.palette.warning.main, 0.08),
              border: 1,
              borderColor: (theme) => alpha(theme.palette.warning.main, 0.3),
              opacity: state.current ? 1 : 0.6,
              transition: "opacity 150ms",
              ...appear,
              "@media (prefers-reduced-motion: reduce)": { animation: "none", transition: "none" },
            }}
          >
            <Typography variant="body2">
              <b>
                {t("adminSettings.freeSpace.supporting.dryRun", {
                  count: run.files,
                  files: number(run.files),
                  size: formatFileSize(run.bytes),
                })}
              </b>{" "}
              {t("adminSettings.freeSpace.supporting.fromModels", { count: run.models, models: number(run.models) })}{" "}
              {t(
                state.importedOnly
                  ? "adminSettings.freeSpace.supporting.untouched"
                  : "adminSettings.freeSpace.supporting.untouchedAll",
              )}
            </Typography>
            {onShowFiles && state.filter && run.files > 0 && (
              <Link
                component="button"
                type="button"
                variant="body2"
                onClick={() => state.filter && onShowFiles(state.filter)}
                sx={{ mt: 0.5 }}
              >
                {t("adminSettings.freeSpace.supporting.showFiles")}
              </Link>
            )}
            {run.kept > 0 && (
              <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
                {t("adminSettings.freeSpace.supporting.kept", { count: run.kept, files: number(run.kept) })}
              </Typography>
            )}
            {shown.length > 0 && (
              <Box component="ul" sx={{ listStyle: "none", m: 0, mt: 0.75, p: 0 }}>
                {shown.map((each) => (
                  <PersonRow key={each.user_id} name={each.name} files={each.files} bytes={each.bytes} />
                ))}
                {rest.length > 0 && (
                  <PersonRow
                    name={t("adminSettings.freeSpace.supporting.morePeople", { count: rest.length })}
                    files={restSum.files}
                    bytes={restSum.bytes}
                  />
                )}
              </Box>
            )}
          </Box>
        )
      )}
    </Stack>
  );
}

function PersonRow({ name, files, bytes }: { name: string; files: number; bytes: number }) {
  const { t, i18n } = useTranslation("app");
  return (
    <Box component="li" sx={{ display: "flex", justifyContent: "space-between", gap: 2 }}>
      <Typography variant="body2" noWrap>
        {name}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ flexShrink: 0 }}>
        {t("adminSettings.freeSpace.supporting.personFiles", {
          count: files,
          files: files.toLocaleString(i18n.language),
          size: formatFileSize(bytes),
        })}
      </Typography>
    </Box>
  );
}
