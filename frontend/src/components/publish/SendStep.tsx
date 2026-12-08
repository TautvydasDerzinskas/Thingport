import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";
import Link from "@mui/material/Link";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutline";
import type { PublishInput, PublishVisibility } from "../../api/publish";
import type { PublishRules } from "../../providers/_lib/types.generated";
import Segmented from "../controls/Segmented";
import InlineNote from "../InlineNote";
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
    <Stack spacing={1.5}>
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
      <InlineNote tone="info">{t(`publish.send.${input.visibility}Help`, { site })}</InlineNote>
      <Typography variant="body2" color="text.secondary">
        {t("publish.send.summary", {
          title: input.title,
          profiles: t("publish.send.profiles", {
            count: input.visibility === "draft" ? Math.min(1, input.profiles.length) : input.profiles.length,
          }),
          pictures: t("publish.send.pictures", { count: input.pictures.length }),
        })}
      </Typography>
      {/* Polite and always there, so what's added while Send is open (a check finding the 3MF can't go) is read out. */}
      <Box aria-live="polite">
        {measuring && gaps.length === 0 && (
          <InlineNote tone="neutral" icon={<CircularProgress size={14} color="inherit" />}>
            {t("publish.send.measuring", { site })}
          </InlineNote>
        )}
        {gaps.length > 0 && (
          <Box component="section" aria-labelledby="publish-before">
            <Typography
              id="publish-before"
              variant="caption"
              component="h3"
              color="text.secondary"
              sx={{ m: 0, fontWeight: 600, textTransform: "uppercase", letterSpacing: 0.6 }}
            >
              {t("publish.send.before")}
            </Typography>
            <Stack component="ul" spacing={0.5} sx={{ listStyle: "none", m: 0, mt: 0.5, p: 0 }}>
              {gaps.map(({ step, what }) => (
                <li key={`${step}-${what}`}>
                  <Link
                    component="button"
                    type="button"
                    underline="hover"
                    color="error"
                    onClick={() => onGoTo(step)}
                    sx={{ display: "inline-flex", alignItems: "center", gap: 0.75, textAlign: "left" }}
                  >
                    <ErrorOutlineIcon aria-hidden sx={{ fontSize: 16 }} />
                    <Typography variant="body2" component="span">
                      {t(`publish.missing.${what}`, {
                        max: rules.tagsMax,
                        tagMax: tagMaxOf(rules),
                        descriptionMax: descriptionMaxOf(rules),
                        linksMax: LINKS_MAX,
                      })}
                    </Typography>
                    <ChevronRightIcon aria-hidden sx={{ fontSize: 16, opacity: 0.6 }} />
                  </Link>
                </li>
              ))}
            </Stack>
          </Box>
        )}
      </Box>
    </Stack>
  );
}
