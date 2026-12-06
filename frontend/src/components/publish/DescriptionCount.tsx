import { useTranslation } from "react-i18next";
import type { DescriptionLengths } from "../../api/publish";
import type { PublishRules } from "../../providers/_lib/types.generated";
import HelpTip from "../HelpTip";

type Props = {
  /** The count, as the wizard writes it ("120/3000"). */
  count: string;
  rules: PublishRules;
  site: string;
  /** The description measured as sites count it: undefined while it's measured, null where it couldn't be. */
  measured: DescriptionLengths | null | undefined;
};

/** A description's count toward a site's limit, with a "?" saying how the site counts it where that isn't as typed,
 *  or that it's counted as typed while it's measured so, or where it couldn't be. */
export default function DescriptionCount({ count, rules, site, measured }: Props) {
  const { t } = useTranslation("models");
  const as =
    rules.descriptionAs && (measured === null ? "typed" : measured === undefined ? "pending" : rules.descriptionAs);
  return (
    <>
      {count}
      {as && <HelpTip text={t(`publish.details.countedAs.${as}`, { site })} />}
    </>
  );
}
