import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import Autocomplete from "@mui/material/Autocomplete";
import Chip from "@mui/material/Chip";
import MenuItem from "@mui/material/MenuItem";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import type { DescriptionLengths, PublishForm, PublishInput, PublishSource } from "../../api/publish";
import type { LicenseOption } from "../../api/prints";
import type { PublishRules } from "../../providers/_lib/types.generated";
import Segmented from "../controls/Segmented";
import HelpTip from "../HelpTip";
import DescriptionCount from "./DescriptionCount";
import {
  descriptionLengthOf,
  descriptionMaxOf,
  isWebLink,
  licensesFor,
  LINKS_MAX,
  showsNothing,
  tagCount,
  tagMaxOf,
} from "./publishSteps";

type Props = {
  form: PublishForm;
  input: PublishInput;
  rules: PublishRules;
  /** The description's lengths as the server counts them (useDescriptionLengths): undefined while they're measured,
   *  null where they couldn't be or aren't needed. */
  measured: DescriptionLengths | null | undefined;
  licenses: LicenseOption[];
  site: string;
  onChange: (changes: Partial<PublishInput>) => void;
};

type Category = { id: string; name: string; group: string };
/** Unanswered ("") until one of the two is picked. */
type AiAnswer = "yes" | "no" | "";

/** What the model is: its title, summary, description, category and tags on the site, its licence, whose it is, and
 *  whether it was made with AI, where the site asks. */
export default function DetailsStep({ form, input, rules, measured, licenses, site, onChange }: Props) {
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
  const allowed = licensesFor(form, input);
  // From another site as the server has it: what its licence allows decides how it may go. Its page there, where
  // Thingport knows it, is the original's link, whatever is typed.
  const fromSource = Boolean(form.source_licenses);
  const linkedSource = Boolean(form.source_url);
  const locked = fromSource && allowed.length === 1;
  const count = (length: number, max: number) => t("publish.details.count", { count: length, max });
  // Counted as it's sent, trimmed; what's typed stays as it is, spaces between words and all.
  const titleLength = input.title.trim().length;
  const summaryLength = input.summary.trim().length;
  const longTag = input.tags.some((tag) => tag.trim().length > tagMaxOf(rules));
  const manyTags = Boolean(rules.tagsMax && tagCount(input.tags) > rules.tagsMax);
  const descriptionMax = descriptionMaxOf(rules);
  // Counted as the site gets it: as plain text, a link's address written out.
  const descriptionLength = descriptionLengthOf(input.description, rules, measured ?? null);
  const longDescription = descriptionLength > descriptionMax;
  const longLinks = Boolean(measured?.linksTooLong);
  const noWords = Boolean(rules.descriptionRequired) && showsNothing(input.description);

  const originHelp = t(fromSource ? "publish.details.fromSourceHelp" : "publish.details.originHelp");

  const pickSource = (source: PublishSource) => {
    const next = { ...input, source };
    const fits = licensesFor(form, next);
    onChange({
      source,
      original_url: source === "original" ? null : (input.original_url ?? form.source_url),
      // A licence its source doesn't allow as this one gives way to the first that it does.
      license: fits.includes(input.license) ? input.license : (fits[0] ?? ""),
    });
  };

  return (
    <Stack spacing={2}>
      <TextField
        size="small"
        required
        label={t("publish.details.title")}
        value={input.title}
        onChange={(event) => onChange({ title: event.target.value })}
        error={titleLength > rules.titleMax}
        helperText={count(titleLength, rules.titleMax)}
        slotProps={{ htmlInput: { maxLength: rules.titleMax + 20 } }}
      />
      {rules.summaryMax && (
        <TextField
          size="small"
          required
          label={t("publish.details.summary")}
          value={input.summary}
          onChange={(event) => onChange({ summary: event.target.value })}
          error={summaryLength > rules.summaryMax}
          helperText={count(summaryLength, rules.summaryMax)}
          slotProps={{ htmlInput: { maxLength: rules.summaryMax + 20 } }}
        />
      )}
      <TextField
        size="small"
        multiline
        minRows={3}
        maxRows={8}
        required={Boolean(rules.descriptionRequired)}
        label={t("publish.details.description")}
        value={input.description}
        onChange={(event) => onChange({ description: event.target.value })}
        error={longLinks || longDescription || noWords}
        helperText={
          longLinks ? (
            t("publish.missing.descriptionLinksLong", { linksMax: LINKS_MAX })
          ) : longDescription ? (
            t("publish.missing.descriptionLong", { descriptionMax })
          ) : noWords ? (
            t("publish.missing.descriptionPicturesOnly")
          ) : input.source === "remix" && !rules.remixNote ? (
            t("publish.details.remixNote", { site })
          ) : rules.descriptionMax ? (
            <DescriptionCount
              count={count(descriptionLength, rules.descriptionMax)}
              rules={rules}
              site={site}
              measured={measured}
            />
          ) : undefined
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
        renderInput={(params) => <TextField {...params} required label={t("publish.details.category", { site })} />}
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
            error={longTag || manyTags}
            helperText={
              longTag
                ? t("publish.missing.tagLong", { tagMax: tagMaxOf(rules) })
                : manyTags
                  ? t("publish.missing.tagCount", { max: rules.tagsMax })
                  : rules.listedTagsOnly
                    ? t("publish.details.listedTags", { site })
                    : undefined
            }
          />
        )}
      />
      <Stack direction="row" alignItems="center" spacing={1} useFlexGap flexWrap="wrap">
        <Segmented<PublishSource>
          label={t("publish.details.origin")}
          value={input.source}
          options={rules.sources
            // A model from another site goes as a remix or a reupload of it, where its licence allows that.
            .filter((source) =>
              fromSource ? source !== "original" && (form.source_licenses?.[source]?.length ?? 0) > 0 : true,
            )
            .map((source) => ({ value: source, label: t(`publish.details.${source}`) }))}
          onChange={pickSource}
        />
        <HelpTip
          text={[originHelp, ...(rules.sources.includes("reupload") ? [t("publish.details.reuploadHelp")] : [])].join(
            " ",
          )}
          content={
            rules.sources.includes("reupload") ? (
              <>
                <Typography variant="body2">{originHelp}</Typography>
                <Typography variant="body2" sx={{ mt: 1 }}>
                  {t("publish.details.reuploadHelp")}
                </Typography>
              </>
            ) : undefined
          }
        />
      </Stack>
      {input.source !== "original" && (
        <TextField
          size="small"
          required
          label={t("publish.details.originalUrl")}
          value={input.original_url ?? ""}
          onChange={(event) => onChange({ original_url: event.target.value })}
          // A model from another site is a remix of its page there, as the licence is that page's.
          disabled={linkedSource}
          error={!linkedSource && Boolean(input.original_url) && !isWebLink(input.original_url)}
          placeholder="https://"
          slotProps={{
            input: linkedSource ? { startAdornment: <LockOutlinedIcon fontSize="small" sx={{ mr: 1 }} /> } : undefined,
          }}
        />
      )}
      {rules.remixNote && input.source === "remix" && (
        <TextField
          size="small"
          multiline
          minRows={2}
          required
          label={t("publish.details.changes")}
          value={input.remix_note}
          onChange={(event) => onChange({ remix_note: event.target.value })}
        />
      )}
      <TextField
        select
        size="small"
        required
        label={t("publish.details.license")}
        value={allowed.includes(input.license) ? input.license : ""}
        onChange={(event) => onChange({ license: event.target.value })}
        disabled={locked}
        helperText={locked ? t("publish.details.licenseLocked") : undefined}
        slotProps={{
          input: locked ? { startAdornment: <LockOutlinedIcon fontSize="small" sx={{ mr: 1 }} /> } : undefined,
        }}
      >
        {allowed.map((id) => (
          <MenuItem key={id} value={id}>
            {licenseName(id)}
          </MenuItem>
        ))}
      </TextField>
      {rules.aiGenerated && (
        <Stack direction="row" alignItems="center" spacing={1}>
          <Typography variant="body2">{t("publish.details.aiGenerated")}</Typography>
          <Segmented<AiAnswer>
            label={t("publish.details.aiGenerated")}
            value={input.ai_generated === null ? "" : input.ai_generated ? "yes" : "no"}
            options={[
              { value: "no", label: t("publish.details.aiNo") },
              { value: "yes", label: t("publish.details.aiYes") },
            ]}
            onChange={(answer) => onChange({ ai_generated: answer === "yes" })}
          />
          <HelpTip text={t("publish.details.aiHelp", { site })} />
        </Stack>
      )}
    </Stack>
  );
}
