import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import Paper from "@mui/material/Paper";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import {
  adminApi,
  type PhotoKeep,
  type SiteFilesLimit,
  type StorageUsage,
  type SupportingFilter,
} from "../../api/admin";
import { UnauthorizedError } from "../../api/client";
import { settingsApi } from "../../api/settings";
import { useSettingRow } from "../../components/settingRow";
import { AnimatedTile } from "../../components/storageAnimations/parts";
import { useToast } from "../../components/ToastProvider";
import FloatingFolderAnimation from "../../components/storageAnimations/FloatingFolderAnimation";
import ConsumeSection from "./ConsumeSection";
import FileReuseSection from "./FileReuseSection";
import FreeUpSpaceDialog from "./FreeUpSpaceDialog";
import LicenseFilesSection from "./LicenseFilesSection";
import PhotosPerModelRow from "./PhotosPerModelRow";
import SiteFilesLimitRow from "./SiteFilesLimitRow";
import StorageBrowserDialog from "./StorageBrowserDialog";
import StorageSection from "./StorageSection";
import StorageUsageCard from "./StorageUsageCard";
import { useStorageCleanup } from "./useStorageCleanup";

type Props = {
  onUnauthorized?: () => void;
};

/** Where model files go: what's stored now, the folder layout, and the folder they're picked up from. */
export default function StoragePage({ onUnauthorized }: Props) {
  const { t } = useTranslation("app");
  // true: the browser on its own; with a filter: on what Free up space's supporting files would delete.
  const [browsing, setBrowsing] = useState<boolean | { supporting: SupportingFilter }>(false);
  const [freeing, setFreeing] = useState(false);
  // undefined while loading; null when it couldn't be measured.
  const [usage, setUsage] = useState<StorageUsage | null | undefined>(undefined);
  const toast = useToast();
  // null is "All". Saved as it's picked, in order: a read can't put back what a pick changed (useSettingRow).
  const [photos, photosRow] = useSettingRow<PhotoKeep | null>({
    load: settingsApi.getPhotosPerModel,
    save: settingsApi.updatePhotosPerModel,
    onError: (err, during) => {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else if (during === "save") toast({ message: t("adminSettings.photosPerModel.saveFailed"), severity: "error" });
    },
  });
  const [siteFiles, siteFilesRow] = useSettingRow<SiteFilesLimit>({
    load: settingsApi.getSiteFilesLimit,
    save: settingsApi.updateSiteFilesLimit,
    onError: (err, during) => {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else if (during === "save") toast({ message: t("adminSettings.siteFilesLimit.saveFailed"), severity: "error" });
    },
  });
  useEffect(() => void siteFilesRow.reload(), [siteFilesRow]);

  const load = useCallback(() => {
    adminApi.getStorageUsage().then(setUsage, (err: unknown) => {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      setUsage(null);
    });
    void photosRow.reload();
  }, [onUnauthorized, photosRow]);
  useEffect(load, [load]);
  // A clean-up that ends changes both: what's on disk, and the photos setting when it trimmed them.
  const { cleanup, running, start } = useStorageCleanup(load, onUnauthorized);

  return (
    <Stack spacing={4} divider={<Divider />}>
      <Paper variant="outlined" sx={{ p: 2.5 }}>
        <Stack direction="row" spacing={2.5} alignItems="flex-start">
          <AnimatedTile>
            <FloatingFolderAnimation size={76} />
          </AnimatedTile>
          <Stack spacing={1.5} divider={<Divider />} sx={{ flex: 1, minWidth: 0 }}>
            <StorageUsageCard usage={usage} freeing={running} onFreeUp={() => setFreeing(true)} />
            <Stack direction={{ xs: "column", sm: "row" }} spacing={2} alignItems={{ sm: "center" }}>
              <Box sx={{ flex: 1 }}>
                <Typography variant="subtitle1" fontWeight={600}>
                  {t("adminSettings.storageBrowser.heading")}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {t("adminSettings.storageBrowser.subtitle")}
                </Typography>
              </Box>
              <Button variant="outlined" onClick={() => setBrowsing(true)} sx={{ flexShrink: 0 }}>
                {t("adminSettings.storageBrowser.open")}
              </Button>
            </Stack>
            <PhotosPerModelRow state={photos} onPick={(keep) => void photosRow.pick(keep)} />
            <SiteFilesLimitRow state={siteFiles} onPick={(limit) => void siteFilesRow.pick(limit)} />
          </Stack>
        </Stack>
      </Paper>
      <StorageSection onUnauthorized={onUnauthorized} />
      <FileReuseSection onUnauthorized={onUnauthorized} />
      <LicenseFilesSection onUnauthorized={onUnauthorized} />
      <ConsumeSection onUnauthorized={onUnauthorized} />
      {browsing && (
        <StorageBrowserDialog
          // A new look from Free up space starts afresh.
          key={JSON.stringify(browsing)}
          supporting={browsing === true ? null : browsing.supporting}
          onClose={() => setBrowsing(false)}
          onUnauthorized={onUnauthorized}
        />
      )}
      {/* A run to follow opens it without a measurement too, as its progress needs none. */}
      {freeing && (usage || cleanup) && (
        <FreeUpSpaceDialog
          usage={usage ?? null}
          cleanup={cleanup}
          keepSetting={photos.value ?? null}
          onStart={start}
          onClose={() => setFreeing(false)}
          onUnauthorized={onUnauthorized}
          onShowSupporting={(filter) => setBrowsing({ supporting: filter })}
        />
      )}
    </Stack>
  );
}
