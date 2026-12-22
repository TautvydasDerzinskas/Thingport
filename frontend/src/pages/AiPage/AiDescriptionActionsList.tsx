import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import CampaignOutlinedIcon from "@mui/icons-material/CampaignOutlined";
import ChatBubbleOutlineIcon from "@mui/icons-material/ChatBubbleOutlineOutlined";
import DeleteSweepOutlinedIcon from "@mui/icons-material/DeleteSweepOutlined";
import EditNoteOutlinedIcon from "@mui/icons-material/EditNoteOutlined";
import FormatListBulletedIcon from "@mui/icons-material/FormatListBulleted";
import SpellcheckIcon from "@mui/icons-material/Spellcheck";
import TranslateIcon from "@mui/icons-material/Translate";
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import type { AiDescriptionActions, AiDescriptionOptions } from "../../api/aiDescriptions";
import LanguageFlag from "../../components/LanguageFlag";
import LanguagePicker from "../../components/LanguagePicker";
import Segmented from "../../components/controls/Segmented";
import { SUPPORTED_LANGUAGES } from "../../constants/languages";

export const MAX_INSTRUCTIONS = 1000;

type RowKey = keyof AiDescriptionActions | "instructions";

// In the order the settings list them.
const ROWS: [RowKey, ReactNode][] = [
  ["translate", <TranslateIcon key="icon" fontSize="small" />],
  ["remove_self_promotion", <CampaignOutlinedIcon key="icon" fontSize="small" />],
  ["remove_unrelated", <DeleteSweepOutlinedIcon key="icon" fontSize="small" />],
  ["fix_spelling", <SpellcheckIcon key="icon" fontSize="small" />],
  ["improve_formatting", <FormatListBulletedIcon key="icon" fontSize="small" />],
  ["generate_missing", <EditNoteOutlinedIcon key="icon" fontSize="small" />],
  ["instructions", <ChatBubbleOutlineIcon key="icon" fontSize="small" />],
];
const PROMOTION = ["promo_author_pages", "promo_social", "promo_other_models"] as const;
const FORMATTING = ["format_lists", "format_headings"] as const;

const appear = {
  animation: "ai-choices-in 180ms ease-out",
  "@keyframes ai-choices-in": {
    from: { opacity: 0, transform: "translateY(-4px)" },
    to: { opacity: 1, transform: "none" },
  },
  "@media (prefers-reduced-motion: reduce)": { animation: "none" },
} as const;

/** One of several choices that can each be on. */
function ChoiceChip({
  label,
  on,
  onClick,
  disabled,
  language,
}: {
  label: string;
  on: boolean;
  onClick: () => void;
  disabled?: boolean;
  /** A language's code, for its flag. */
  language?: string;
}) {
  return (
    <Chip
      size="small"
      variant="outlined"
      color={on ? "primary" : "default"}
      icon={
        language ? (
          <Box component="span" sx={{ display: "inline-flex" }}>
            <LanguageFlag code={language} height={11} />
          </Box>
        ) : undefined
      }
      label={label}
      lang={language}
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      sx={{
        "& .MuiChip-icon": { ml: 0.75, mr: -0.25 },
        color: on ? (theme) => theme.thingport.headingText : "text.secondary",
        ...(on && { bgcolor: "action.selected" }),
      }}
    />
  );
}

type Props = {
  actions: AiDescriptionActions;
  options: AiDescriptionOptions;
  /** Without the preview image, a missing description has nothing to be written from. */
  sendImage: boolean;
  disabled: boolean;
  onActionsChange: (actions: AiDescriptionActions) => void;
  onOptionsChange: (options: AiDescriptionOptions) => void;
};

/** What the AI may do to a description: a switch each, with its choices under it while it's on. */
export default function AiDescriptionActionsList({
  actions,
  options,
  sendImage,
  disabled,
  onActionsChange,
  onOptionsChange,
}: Props) {
  const { t } = useTranslation("app");
  const baseId = useId();
  const text = (key: string) => t(`adminSettings.aiDescriptions.${key}`);
  const set = (patch: Partial<AiDescriptionOptions>) => onOptionsChange({ ...options, ...patch });

  const choices = (key: RowKey): ReactNode => {
    if (key === "translate") {
      const kept = options.keep_languages;
      return (
        <>
          <Typography variant="body2">{text("options.to")}</Typography>
          <LanguagePicker
            compact
            value={options.translate_to}
            onChange={(code) => set({ translate_to: code })}
            label={text("options.toLabel")}
            disabled={disabled}
          />
          {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role */}
          <Box role="group" aria-labelledby={`${baseId}-keep`} sx={{ display: "contents" }}>
            <Typography variant="body2" id={`${baseId}-keep`}>
              {text("options.keep")}
            </Typography>
            {SUPPORTED_LANGUAGES.filter(({ code }) => code !== options.translate_to).map(({ code, label }) => (
              <ChoiceChip
                key={code}
                language={code}
                label={label}
                on={kept.includes(code)}
                disabled={disabled}
                onClick={() =>
                  set({ keep_languages: kept.includes(code) ? kept.filter((one) => one !== code) : [...kept, code] })
                }
              />
            ))}
          </Box>
        </>
      );
    }
    if (key === "remove_self_promotion") {
      return PROMOTION.map((kind) => (
        <ChoiceChip
          key={kind}
          label={text(`options.${kind}`)}
          on={options[kind]}
          disabled={disabled}
          onClick={() => {
            // With the last kind gone there's nothing left to remove: the switch goes off, and keeps that kind.
            if (PROMOTION.every((one) => options[one] === (one === kind)))
              onActionsChange({ ...actions, remove_self_promotion: false });
            else set({ [kind]: !options[kind] });
          }}
        />
      ));
    }
    if (key === "improve_formatting") {
      return FORMATTING.map((kind) => (
        <ChoiceChip
          key={kind}
          label={text(`options.${kind}`)}
          on={options[kind]}
          disabled={disabled}
          onClick={() => set({ [kind]: !options[kind] })}
        />
      ));
    }
    if (key === "generate_missing") {
      return (
        <Segmented
          label={text("options.length")}
          value={options.missing_length}
          onChange={(missing_length) => set({ missing_length })}
          disabled={disabled}
          options={[
            { value: "short", label: text("options.short") },
            { value: "detailed", label: text("options.detailed") },
          ]}
        />
      );
    }
    if (key === "instructions") {
      return (
        <TextField
          fullWidth
          multiline
          minRows={2}
          maxRows={6}
          size="small"
          value={options.instructions}
          onChange={(event) => set({ instructions: event.target.value })}
          placeholder={text("options.instructionsPlaceholder")}
          disabled={disabled}
          slotProps={{
            htmlInput: { "aria-labelledby": `${baseId}-instructions`, maxLength: MAX_INSTRUCTIONS },
          }}
        />
      );
    }
    return null;
  };

  return (
    <Box sx={{ border: 1, borderColor: "divider", borderRadius: "10px" }}>
      {ROWS.map(([key, icon], index) => {
        const needsImage = key === "generate_missing" && !sendImage;
        const on = !needsImage && (key === "instructions" ? options.use_instructions : actions[key]);
        const content = on ? choices(key) : null;
        return (
          <Box key={key} sx={{ px: 1.75, py: 1.25, ...(index > 0 && { borderTop: 1, borderColor: "divider" }) }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
              <Box
                aria-hidden
                sx={{ display: "flex", color: on ? "primary.main" : "text.secondary", transition: "color 150ms" }}
              >
                {icon}
              </Box>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography
                  id={`${baseId}-${key}`}
                  variant="body2"
                  fontWeight={600}
                  sx={{ color: (theme) => theme.thingport.headingText }}
                >
                  {text(`actions.${key}.title`)}
                </Typography>
                <Typography id={`${baseId}-${key}-hint`} variant="caption" color="text.secondary" component="div">
                  {needsImage ? text("needsImage") : text(`actions.${key}.hint`)}
                </Typography>
              </Box>
              <Switch
                size="small"
                checked={on}
                disabled={disabled || needsImage}
                onChange={(event) => {
                  const checked = event.target.checked;
                  if (key === "instructions") set({ use_instructions: checked });
                  else onActionsChange({ ...actions, [key]: checked });
                }}
                slotProps={{
                  input: { "aria-labelledby": `${baseId}-${key}`, "aria-describedby": `${baseId}-${key}-hint` },
                }}
              />
            </Box>
            {content && (
              <Box
                sx={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 1,
                  mt: 1,
                  ml: { xs: 0, sm: 4 },
                  ...appear,
                }}
              >
                {content}
              </Box>
            )}
          </Box>
        );
      })}
    </Box>
  );
}
