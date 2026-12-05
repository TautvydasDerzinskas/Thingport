import { useId } from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Autocomplete from "@mui/material/Autocomplete";
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import MenuItem from "@mui/material/MenuItem";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import type { DescriptionLengths, PublishForm, PublishInput, PublishSource } from "../../api/publish";
import type { LicenseOption } from "../../api/prints";
import type { ProviderId } from "../../providers/index.generated";
import type { PublishRules } from "../../providers/_lib/types.generated";
import Segmented from "../controls/Segmented";
import HelpTip from "../HelpTip";
import DescriptionCount from "./DescriptionCount";
import { ProviderLogo } from "../Layout/ConfigurationDialog/providerLogos";
import {
  descriptionLengthOf,
  descriptionMaxOf,
  isWebLink,
  LINKS_MAX,
  sharedLicenses,
  sharedSources,
  showsNothing,
  tagMaxOf,
  tagCount,
  type SharedAnswers,
} from "./publishSteps";

/** One site the model goes to, with its form, its own answers (the shared ones in them) and its rules. */
export type SiteForm = { site: ProviderId; name: string; form: PublishForm; input: PublishInput; rules: PublishRules };

type Props = {
  sites: SiteForm[];
  shared: SharedAnswers;
  /** The description's lengths as the server counts them (useDescriptionLengths): undefined while they're measured,
   *  null where they couldn't be or aren't needed. */
  measured: DescriptionLengths | null | undefined;
  licenses: LicenseOption[];
  onShared: (changes: Partial<SharedAnswers>) => void;
  onSite: (site: ProviderId, changes: Partial<PublishInput>) => void;
};

type Category = { id: string; name: string; group: string };
type AiAnswer = "yes" | "no" | "";

/** A site's categories, its sub-categories under their parents; a category with none is its own. */
function categoriesOf(form: PublishForm): Category[] {
  const byId = new Map(form.options.categories.map((c) => [c.id, c]));
  const parents = new Set(form.options.categories.map((c) => c.parent_id).filter(Boolean));
  return form.options.categories
    .filter((c) => !parents.has(c.id))
    .map((c) => ({ id: c.id, name: c.name, group: c.parent_id ? (byId.get(c.parent_id)?.name ?? "") : c.name }));
}

/** What the model is, for several sites at once: what they share entered once, then a row per site for its category,
 *  and the fields only some sites ask for, under that site's name. */
export default function MultiDetailsStep({ sites, shared, measured, licenses, onShared, onSite }: Props) {
  const { t, i18n } = useTranslation("models");
  const titleLength = shared.title.trim().length;
  // The counts under the title, each site's limit: what the title field is described by.
  const titleCounts = useId();
  // Of the sites a picked tag is too long for, the one taking the shortest: shortened to its limit, it fits them all.
  const longTag = sites
    .filter((s) => shared.tags.some((tag) => tag.trim().length > tagMaxOf(s.rules)))
    .toSorted((a, b) => tagMaxOf(a.rules) - tagMaxOf(b.rules))[0];
  // Of the sites taking fewer tags than are picked, the one taking fewest.
  const fewerTags = sites
    .filter((s) => s.rules.tagsMax && tagCount(shared.tags) > s.rules.tagsMax)
    .toSorted((a, b) => a.rules.tagsMax! - b.rules.tagsMax!)[0];
  // Of the sites the description is too long for, each counting it as it gets it, the one taking the shortest.
  const descriptionLength = (s: SiteForm) => descriptionLengthOf(shared.description, s.rules, measured ?? null);
  const longDescription = sites
    .filter((s) => descriptionLength(s) > descriptionMaxOf(s.rules))
    .toSorted((a, b) => descriptionMaxOf(a.rules) - descriptionMaxOf(b.rules))[0];
  // The shortest a site that limits it takes, whose count shows under it.
  const descriptionLimit = sites
    .filter((s) => s.rules.descriptionMax)
    .toSorted((a, b) => a.rules.descriptionMax! - b.rules.descriptionMax!)[0];
  const noWords = sites.some((s) => s.rules.descriptionRequired) && showsNothing(shared.description);
  const longLinks = Boolean(measured?.linksTooLong);
  // The sites that keep only tags they have already.
  const listedTags = sites.filter((s) => s.rules.listedTagsOnly).map((s) => s.name);
  const allowed = sharedLicenses(sites);
  const sources = sharedSources(sites);
  const licenseName = (id: string) => licenses.find((l) => l.id === id)?.name ?? id;
  // The same model on each: where it came from is the same for every site.
  const sourceUrl = sites[0]?.form.source_url ?? null;
  const fromSource = Boolean(sites[0]?.form.source_licenses);

  const pickSource = (source: PublishSource) => {
    const next = sharedLicenses(sites.map((s) => ({ form: s.form, input: { ...s.input, source } })));
    onShared({
      source,
      original_url: source === "original" ? null : (shared.original_url ?? sourceUrl),
      license: next.includes(shared.license) ? shared.license : (next[0] ?? ""),
    });
  };

  return (
    <Stack spacing={2}>
      <Box>
        <TextField
          size="small"
          fullWidth
          required
          label={t("publish.details.title")}
          value={shared.title}
          onChange={(event) => onShared({ title: event.target.value })}
          error={sites.some((s) => titleLength > s.rules.titleMax)}
          slotProps={{ htmlInput: { "aria-describedby": titleCounts } }}
        />
        {/* Counted as it's sent, trimmed, against each site's limit. */}
        <Stack id={titleCounts} direction="row" spacing={1.5} useFlexGap flexWrap="wrap" sx={{ mt: 0.5, px: 1.5 }}>
          {sites.map((s) => (
            <Typography
              key={s.site}
              variant="caption"
              color={titleLength > s.rules.titleMax ? "error" : "text.secondary"}
              fontWeight={titleLength > s.rules.titleMax ? 600 : undefined}
            >
              {s.name} {t("publish.details.count", { count: titleLength, max: s.rules.titleMax })}
            </Typography>
          ))}
        </Stack>
      </Box>
      <TextField
        size="small"
        multiline
        minRows={3}
        maxRows={8}
        required={sites.some((s) => s.rules.descriptionRequired)}
        label={t("publish.details.description")}
        value={shared.description}
        onChange={(event) => onShared({ description: event.target.value })}
        error={longLinks || Boolean(longDescription) || noWords}
        helperText={
          longLinks
            ? t("publish.missing.descriptionLinksLong", { linksMax: LINKS_MAX })
            : longDescription
              ? `${longDescription.rules.descriptionMax ? `${longDescription.name}: ` : ""}${t("publish.missing.descriptionLong", { descriptionMax: descriptionMaxOf(longDescription.rules) })}`
              : noWords
                ? t("publish.missing.descriptionPicturesOnly")
                : descriptionLimit && (
                    <DescriptionCount
                      count={`${descriptionLimit.name} ${t("publish.details.count", { count: descriptionLength(descriptionLimit), max: descriptionLimit.rules.descriptionMax })}`}
                      rules={descriptionLimit.rules}
                      site={descriptionLimit.name}
                      measured={measured}
                    />
                  )
        }
      />
      <Autocomplete
        size="small"
        multiple
        freeSolo
        options={[]}
        value={shared.tags}
        onChange={(_event, next) =>
          onShared({ tags: [...new Set(next.map((tag) => String(tag).trim()).filter(Boolean))] })
        }
        renderTags={(tags, getTagProps) =>
          tags.map((tag, i) => <Chip size="small" label={tag} {...getTagProps({ index: i })} key={tag} />)
        }
        renderInput={(params) => (
          <TextField
            {...params}
            label={t("publish.details.tags")}
            placeholder={t("publish.details.tagsHint")}
            error={Boolean(longTag || fewerTags)}
            helperText={
              longTag
                ? `${longTag.rules.tagMax ? `${longTag.name}: ` : ""}${t("publish.missing.tagLong", { tagMax: tagMaxOf(longTag.rules) })}`
                : fewerTags
                  ? `${fewerTags.name}: ${t("publish.missing.tagCount", { max: fewerTags.rules.tagsMax })}`
                  : listedTags.length
                    ? t("publish.details.listedTags", {
                        site: new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(listedTags),
                      })
                    : undefined
            }
          />
        )}
      />
      <Stack direction="row" alignItems="center" spacing={1} useFlexGap flexWrap="wrap">
        <Segmented<PublishSource>
          label={t("publish.details.origin")}
          value={shared.source}
          options={sources.map((source) => ({ value: source, label: t(`publish.details.${source}`) }))}
          onChange={pickSource}
        />
        <HelpTip text={t(fromSource ? "publish.details.fromSourceHelp" : "publish.details.originHelp")} />
      </Stack>
      {shared.source !== "original" && (
        <TextField
          size="small"
          required
          label={t("publish.details.originalUrl")}
          value={shared.original_url ?? ""}
          onChange={(event) => onShared({ original_url: event.target.value })}
          // A model from another site is a remix of its page there, as the licence is that page's.
          disabled={Boolean(sourceUrl)}
          error={!sourceUrl && Boolean(shared.original_url) && !isWebLink(shared.original_url)}
          placeholder="https://"
          slotProps={{
            input: sourceUrl ? { startAdornment: <LockOutlinedIcon fontSize="small" sx={{ mr: 1 }} /> } : undefined,
          }}
        />
      )}
      {allowed.length ? (
        <TextField
          select
          size="small"
          required
          label={t("publish.details.license")}
          value={allowed.includes(shared.license) ? shared.license : ""}
          onChange={(event) => onShared({ license: event.target.value })}
        >
          {allowed.map((id) => (
            <MenuItem key={id} value={id}>
              {licenseName(id)}
            </MenuItem>
          ))}
        </TextField>
      ) : (
        <Alert severity="warning">{t("publish.multi.noSharedLicense")}</Alert>
      )}

      {sites.map((s) => (
        <SiteRow key={s.site} siteForm={s} onSite={onSite} />
      ))}
    </Stack>
  );
}

/** A site's own answers in the Details step: its category, and what only it asks for. */
function SiteRow({ siteForm, onSite }: { siteForm: SiteForm; onSite: Props["onSite"] }) {
  const { t } = useTranslation("models");
  const { site, name, form, input, rules } = siteForm;
  const categories = categoriesOf(form);
  const category = categories.find((c) => c.id === input.category_id) ?? null;
  const summaryLength = input.summary.trim().length;
  const change = (changes: Partial<PublishInput>) => onSite(site, changes);
  return (
    <Stack spacing={1} sx={{ pt: 1, borderTop: 1, borderColor: "divider" }}>
      <Stack direction="row" spacing={1} alignItems="center">
        <ProviderLogo id={site} size={18} />
        <Typography variant="body2" fontWeight={600}>
          {name}
        </Typography>
      </Stack>
      <Autocomplete
        size="small"
        options={categories}
        groupBy={(c) => c.group}
        getOptionLabel={(c) => c.name}
        value={category}
        onChange={(_event, next) => change({ category_id: next?.id ?? null })}
        isOptionEqualToValue={(a, b) => a.id === b.id}
        renderInput={(params) => (
          <TextField {...params} required label={t("publish.details.category", { site: name })} />
        )}
      />
      {rules.summaryMax && (
        <TextField
          size="small"
          required
          label={t("publish.details.summary")}
          value={input.summary}
          onChange={(event) => change({ summary: event.target.value })}
          error={summaryLength > rules.summaryMax}
          helperText={t("publish.details.count", { count: summaryLength, max: rules.summaryMax })}
          slotProps={{ htmlInput: { maxLength: rules.summaryMax + 20 } }}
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
          onChange={(event) => change({ remix_note: event.target.value })}
        />
      )}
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
            onChange={(answer) => change({ ai_generated: answer === "yes" })}
          />
          <HelpTip text={t("publish.details.aiHelp", { site: name })} />
        </Stack>
      )}
    </Stack>
  );
}
