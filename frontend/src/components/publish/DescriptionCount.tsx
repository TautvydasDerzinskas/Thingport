import { useTranslation } from "react-i18next";
import type { PublishRules } from "../../providers/_lib/types.generated";
import HelpTip from "../HelpTip";

type Props = {
  /** The count, as the wizard writes it ("120/3000"). */
  count: string;
  rules: PublishRules;
  site: string;
};

/** A description's count toward a site's limit, with a "?" saying how the site counts it where that isn't as typed. */
export default function DescriptionCount({ count, rules, site }: Props) {
  const { t } = useTranslation("models");
  return (
    <>
      {count}
      {rules.descriptionAs && <HelpTip text={t(`publish.details.countedAs.${rules.descriptionAs}`, { site })} />}
    </>
  );
}
