import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Link from "@mui/material/Link";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import type { PublishInput, PublishVisibility } from "../../api/publish";
import type { PublishRules } from "../../providers/_lib/types.generated";
import Segmented from "../controls/Segmented";
import { descriptionMaxOf, LINKS_MAX, tagMaxOf, type Missing, type PublishStep } from "./publishSteps";

type Props = {
  input: PublishInput;
  rules: PublishRules;
  site: string;
  steps: PublishStep[];
  missing: Record<PublishStep, Missing[]>;
  /** Its description is being measured as the site counts it and checked against what any site takes, which Publish
   *  waits for. */
  measuring: boolean;
  onChange: (changes: Partial<PublishInput>) => void;
  onGoTo: (step: PublishStep) => void;
};

/** How it's sent, what that means on the site, and what's still missing, each a link to its step. */
export default function SendStep({ input, rules, site, steps, missing, measuring, onChange, onGoTo }: Props) {
  const { t } = useTranslation("models");
  const gaps = steps.flatMap((step) => missing[step].map((what) => ({ step, what })));
  return (
    <Stack spacing={2}>
      <Segmented<PublishVisibility>
        label={t("publish.send.as")}
        fullWidth
        value={input.visibility}
        options={rules.visibilities.map((visibility) => ({
          value: visibility,
          label: t(`publish.send.${visibility}`),
        }))}
        onChange={(visibility) => onChange({ visibility })}
      />
      <Alert severity={input.visibility === "public" ? "warning" : "info"} variant="outlined">
        {t(`publish.send.${input.visibility}Help`, { site })}
      </Alert>
      <Typography variant="body2" color="text.secondary">
        {t("publish.send.summary", {
          title: input.title,
          profiles: t("publish.send.profiles", {
            count: input.visibility === "draft" ? Math.min(1, input.profiles.length) : input.profiles.length,
          }),
          pictures: t("publish.send.pictures", { count: input.pictures.length }),
        })}
      </Typography>
      {measuring && gaps.length === 0 && (
        <Alert severity="info" variant="outlined">
          {t("publish.send.measuring", { site })}
        </Alert>
      )}
      {gaps.length > 0 && (
        <Alert severity="error">
          <Stack spacing={0.25}>
            {gaps.map(({ step, what }) => (
              <Link
                key={`${step}-${what}`}
                component="button"
                type="button"
                onClick={() => onGoTo(step)}
                sx={{ textAlign: "left" }}
              >
                {t(`publish.missing.${what}`, {
                  max: rules.tagsMax,
                  tagMax: tagMaxOf(rules),
                  descriptionMax: descriptionMaxOf(rules),
                  linksMax: LINKS_MAX,
                })}
              </Link>
            ))}
          </Stack>
        </Alert>
      )}
    </Stack>
  );
}
