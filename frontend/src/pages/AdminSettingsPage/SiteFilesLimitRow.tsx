import { useTranslation } from "react-i18next";
import { SITE_FILES_LIMIT_OPTIONS, type SiteFilesLimit } from "../../api/admin";
import SettingSegmentedRow from "../../components/SettingSegmentedRow";
import type { SettingRowState } from "../../components/settingRow";

type Props = {
  /** The setting's row (useSettingRow). */
  state: SettingRowState<SiteFilesLimit>;
  onPick: (limit: SiteFilesLimit) => void;
};

/** How much of a site's other files (instructions, documents, drawings) an import keeps beside a model's files. */
export default function SiteFilesLimitRow({ state, onPick }: Props) {
  const { t } = useTranslation("app");
  const value = state.value === undefined ? undefined : String(state.value);
  const label = (option: SiteFilesLimit) =>
    option === "off"
      ? t("adminSettings.siteFilesLimit.off")
      : option === "any"
        ? t("adminSettings.siteFilesLimit.any")
        : t("adminSettings.siteFilesLimit.megabytes", { size: option });
  return (
    <SettingSegmentedRow
      label={t("adminSettings.siteFilesLimit.label")}
      help={t("adminSettings.siteFilesLimit.help")}
      failedText={t("adminSettings.siteFilesLimit.loadFailed")}
      state={{ ...state, value }}
      onPick={(picked) => onPick(SITE_FILES_LIMIT_OPTIONS.find((option) => String(option) === picked) ?? 100)}
      options={SITE_FILES_LIMIT_OPTIONS.map((option) => ({ value: String(option), label: label(option) }))}
    />
  );
}
