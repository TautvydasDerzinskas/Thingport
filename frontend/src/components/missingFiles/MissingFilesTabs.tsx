import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Tab from "@mui/material/Tab";
import Tabs from "@mui/material/Tabs";
import { useModelRepair } from "../Layout/ModelRepairContext";
import MissingFilesPanel from "./MissingFilesPanel";
import MissingSupportingPanel from "./MissingSupportingPanel";

export type MissingFilesTab = "models" | "supporting";

// The missing-files dialog's two parts, also the models page's Repair section: models with no files left, and
// supporting files gone from models that still open. It opens on the one with something missing, models first.

export default function MissingFilesTabs({
  onStarted,
  onTabChange,
}: {
  onStarted?: () => void;
  /** Told the tab shown, so the host can title itself after it. */
  onTabChange?: (tab: MissingFilesTab) => void;
}) {
  const { t } = useTranslation("app");
  const { summary, refresh } = useModelRepair();
  const broken = summary?.broken ?? 0;
  // The counts as the server keeps them now: a restore or removal on a model's page since the last look changed them.
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const supporting = summary?.supporting;
  const [tab, setTab] = useState<MissingFilesTab | null>(null);
  // Chosen once there's something to choose by, and left to the owner after.
  const shown: MissingFilesTab = tab ?? (!broken && supporting?.missing ? "supporting" : "models");

  useEffect(() => onTabChange?.(shown), [shown, onTabChange]);
  // Each tab names the panel it shows, and the panel the tab that shows it.
  const base = useId();
  const tabId = (each: MissingFilesTab) => `${base}-tab-${each}`;
  const panelId = (each: MissingFilesTab) => `${base}-panel-${each}`;

  return (
    <Box>
      <Tabs
        value={shown}
        onChange={(_, value: MissingFilesTab) => setTab(value)}
        variant="fullWidth"
        sx={{ mb: 2, minHeight: 40, borderBottom: 1, borderColor: "divider" }}
      >
        <Tab
          value="models"
          id={tabId("models")}
          aria-controls={panelId("models")}
          label={t("missingFiles.tabs.models", { count: broken })}
          sx={{ minHeight: 40 }}
        />
        <Tab
          value="supporting"
          id={tabId("supporting")}
          aria-controls={panelId("supporting")}
          label={t("missingFiles.tabs.supporting", { count: supporting?.missing ?? 0 })}
          disabled={!supporting}
          sx={{ minHeight: 40 }}
        />
      </Tabs>
      <Box
        key={shown}
        role="tabpanel"
        id={panelId(shown)}
        aria-labelledby={tabId(shown)}
        sx={{
          "@keyframes missingTabIn": { from: { opacity: 0, transform: "translateY(4px)" }, to: { opacity: 1 } },
          animation: "missingTabIn 180ms ease-out",
          "@media (prefers-reduced-motion: reduce)": { animation: "none" },
        }}
      >
        {shown === "supporting" && supporting ? (
          <MissingSupportingPanel supporting={supporting} onStarted={onStarted} />
        ) : (
          <MissingFilesPanel onStarted={onStarted} />
        )}
      </Box>
    </Box>
  );
}
