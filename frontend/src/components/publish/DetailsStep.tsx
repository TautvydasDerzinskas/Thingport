import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import Autocomplete from "@mui/material/Autocomplete";
import Chip from "@mui/material/Chip";
import MenuItem from "@mui/material/MenuItem";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import type { PublishForm, PublishInput, PublishSource } from "../../api/publish";
import type { LicenseOption } from "../../api/prints";
import type { PublishRules } from "../../providers/_lib/types.generated";
import Segmented from "../controls/Segmented";
import HelpTip from "../HelpTip";
import { DESCRIPTION_MAX, isWebLink, TAG_MAX } from "./publishSteps";

type Props = {
  form: PublishForm;
  input: PublishInput;
  rules: PublishRules;
  licenses: LicenseOption[];
  site: string;
  onChange: (changes: Partial<PublishInput>) => void;
};

type Category = { id: string; name: string; group: string };

/** What the model is: its title, description, category and tags on the site, its licence, and whose it is. */
export default function DetailsStep({ form, input, rules, licenses, site, onChange }: Props) {
  const { t } = useTranslation("models");
  // Its sub-categories under their parents; a category with none is its own.
  const categories = useMemo<Category[]>(() => {
    const byId = new Map(form.options.categories.map((c) => [c.id, c]));
    const parents = new Set(form.options.categories.map((c) => c.parent_id).filter(Boolean));
    return form.options.categories
      .filter((c) => !parents.has(c.id))
      .map((c) => ({ id: c.id, name: c.name, group: c.parent_id ? (byId.get(c.parent_id)?.name ?? "") : c.name }));
  }, [form.options.categories]);
  const category = categories.find((c) => c.id === input.category_id) ?? null;
  const licenseName = (id: string) => licenses.find((l) => l.id === id)?.name ?? id;
  const locked = form.locked_license !== null;
  const fromSource = Boolean(form.source_url);
  const count = (length: number, max: number) => t("publish.details.count", { count: length, max });
  // Counted as it's sent, trimmed; what's typed stays as it is, spaces between words and all.
  const titleLength = input.title.trim().length;
  const longTag = input.tags.some((tag) => tag.trim().length > TAG_MAX);
  const longDescription = input.description.length > DESCRIPTION_MAX;

  return (
    <Stack spacing={2}>
      <TextField
        size="small"
        label={t("publish.details.title")}
        value={input.title}
        onChange={(event) => onChange({ title: event.target.value })}
        error={titleLength > rules.titleMax}
        helperText={count(titleLength, rules.titleMax)}
        slotProps={{ htmlInput: { maxLength: rules.titleMax + 20 } }}
      />
      <TextField
        size="small"
        multiline
        minRows={3}
        maxRows={8}
        label={t("publish.details.description")}
        value={input.description}
        onChange={(event) => onChange({ description: event.target.value })}
        error={longDescription}
        helperText={
          longDescription
            ? t("publish.missing.descriptionLong")
            : input.source === "remix"
              ? t("publish.details.remixNote", { site })
              : undefined
        }
      />
      <Autocomplete
        size="small"
        options={categories}
        groupBy={(c) => c.group}
        getOptionLabel={(c) => c.name}
        value={category}
        onChange={(_event, next) => onChange({ category_id: next?.id ?? null })}
        isOptionEqualToValue={(a, b) => a.id === b.id}
        renderInput={(params) => <TextField {...params} label={t("publish.details.category", { site })} />}
      />
      <Autocomplete
        size="small"
        multiple
        freeSolo
        options={[]}
        value={input.tags}
        onChange={(_event, next) =>
          onChange({ tags: [...new Set(next.map((tag) => String(tag).trim()).filter(Boolean))] })
        }
        renderTags={(tags, getTagProps) =>
          tags.map((tag, i) => <Chip size="small" label={tag} {...getTagProps({ index: i })} key={tag} />)
        }
        renderInput={(params) => (
          <TextField
            {...params}
            label={t("publish.details.tags")}
            placeholder={t("publish.details.tagsHint")}
            error={longTag}
            helperText={longTag ? t("publish.missing.tagLong") : undefined}
          />
        )}
      />
      <TextField
        select
        size="small"
        label={t("publish.details.license")}
        value={input.license}
        onChange={(event) => onChange({ license: event.target.value })}
        disabled={locked}
        helperText={locked ? t("publish.details.licenseLocked") : undefined}
        slotProps={{
          input: locked ? { startAdornment: <LockOutlinedIcon fontSize="small" sx={{ mr: 1 }} /> } : undefined,
        }}
      >
        {form.options.licenses.map((id) => (
          <MenuItem key={id} value={id}>
            {licenseName(id)}
          </MenuItem>
        ))}
      </TextField>
      <Stack direction="row" alignItems="center" spacing={1}>
        <Segmented<PublishSource>
          label={t("publish.details.origin")}
          value={input.source}
          disabled={fromSource}
          options={rules.sources.map((source) => ({ value: source, label: t(`publish.details.${source}`) }))}
          onChange={(source) =>
            onChange({ source, original_url: source === "remix" ? (input.original_url ?? form.source_url) : null })
          }
        />
        <HelpTip text={t(fromSource ? "publish.details.fromSourceHelp" : "publish.details.originHelp")} />
      </Stack>
      {input.source === "remix" && (
        <TextField
          size="small"
          label={t("publish.details.originalUrl")}
          value={input.original_url ?? ""}
          onChange={(event) => onChange({ original_url: event.target.value })}
          // A model from another site is a remix of its page there, as the licence is that page's.
          disabled={fromSource}
          error={!fromSource && Boolean(input.original_url) && !isWebLink(input.original_url)}
          placeholder="https://"
          slotProps={{
            input: fromSource ? { startAdornment: <LockOutlinedIcon fontSize="small" sx={{ mr: 1 }} /> } : undefined,
          }}
        />
      )}
    </Stack>
  );
}
