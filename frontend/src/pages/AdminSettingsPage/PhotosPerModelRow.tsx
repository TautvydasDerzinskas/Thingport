import { useTranslation } from "react-i18next";
import { PHOTO_KEEP_OPTIONS, type PhotoKeep } from "../../api/admin";
import SettingSegmentedRow from "../../components/SettingSegmentedRow";
import type { SettingRowState } from "../../components/settingRow";

type Props = {
  /** The setting's row (useSettingRow); null is "All". */
  state: SettingRowState<PhotoKeep | null>;
  onPick: (keep: PhotoKeep | null) => void;
};

const ALL = "all";

/** How many photos an import or a re-sync keeps from a model's page: all of them unless an admin picks fewer. */
export default function PhotosPerModelRow({ state, onPick }: Props) {
  const { t } = useTranslation("app");
  const value = state.value === undefined ? undefined : state.value === null ? ALL : String(state.value);
  return (
    <SettingSegmentedRow
      label={t("adminSettings.photosPerModel.label")}
      help={t("adminSettings.photosPerModel.help")}
      failedText={t("adminSettings.photosPerModel.loadFailed")}
      state={{ ...state, value }}
      onPick={(picked) => onPick(picked === ALL ? null : (Number(picked) as PhotoKeep))}
      options={[
        { value: ALL, label: t("adminSettings.photosPerModel.all") },
        // Most first, as "All" is.
        ...PHOTO_KEEP_OPTIONS.toReversed().map((option) => ({ value: String(option), label: String(option) })),
      ]}
    />
  );
}
