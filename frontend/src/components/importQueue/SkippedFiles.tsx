import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import type { SkippedFile, SkipReason } from "../../api/imports";
import { statusTint } from "../../theme";
import { formatFileSize } from "../../utils/fileSize";
import HelpTip from "../HelpTip";
import { ListRowSkeletons } from "../ListSkeleton";
import { useImportQueue } from "./ImportQueueContext";
import { ListToggle, riseInSx, stillSkeletonsSx, tapTargetSx } from "./queueParts";
import type { QueueJob } from "./queueView";

const REASON_KEY: Record<SkipReason, string> = {
  kind: "kind",
  off: "off",
  limit: "limit",
  "same-name": "sameName",
  gallery: "gallery",
  fetch: "fetch",
};

/** "› N files not kept" under a job whose models left some of a site's files out, opening their names and why. */
export default function SkippedFiles({ job }: { job: QueueJob }) {
  const { t } = useTranslation("app");
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <ListToggle
        open={open}
        onToggle={() => setOpen((was) => !was)}
        label={t("importQueue.skipped.count", { count: job.skipped_count })}
        after={<HelpTip text={t("importQueue.skipped.help")} />}
      />
      {open && <SkippedList job={job} />}
    </>
  );
}

/** Read when opened, and again when the job has left out more since. */
function SkippedList({ job }: { job: QueueJob }) {
  const { loadSkipped } = useImportQueue();
  const [files, setFiles] = React.useState<SkippedFile[] | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    let current = true;
    loadSkipped(job.id).then(
      (loaded) => {
        if (!current) return;
        setFiles(Array.isArray(loaded) ? loaded : []);
        setFailed(false);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
    // The last two aren't read here: each is what asks for another read.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [loadSkipped, job.id, job.skipped_count, attempt]);

  return (
    <SkippedListBody
      files={files}
      failed={failed}
      expected={job.skipped_count}
      onRetry={() => setAttempt((n) => n + 1)}
    />
  );
}

/** What the list shows: its files, a skeleton until the first read, and a failed read with Retry, under what an
 *  earlier read brought when there was one. */
export function SkippedListBody({
  files,
  failed,
  expected,
  onRetry,
}: {
  files: SkippedFile[] | null;
  failed: boolean;
  expected: number;
  onRetry: () => void;
}) {
  const { t } = useTranslation(["app", "common"]);
  const retry = failed && (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 0.75 }}>
      <Typography variant="caption" sx={{ color: (theme) => statusTint(theme, "error").text }}>
        {t("importQueue.skipped.loadFailed")}
      </Typography>
      <Button size="small" color="inherit" onClick={onRetry} sx={tapTargetSx}>
        {t("common:retry")}
      </Button>
    </Box>
  );
  const body = () => {
    if (files) {
      return (
        <>
          <SkippedRows files={files} />
          {retry}
        </>
      );
    }
    if (retry) return retry;
    return (
      <Box sx={{ py: 0.5, ...stillSkeletonsSx }}>
        <ListRowSkeletons count={Math.min(expected || 2, 3)} lead={null} twoLines />
      </Box>
    );
  };

  return <Box sx={{ display: "flex", flexDirection: "column", gap: 0.25, mt: 0.5, ...riseInSx }}>{body()}</Box>;
}

/** Each file with why it was left out, under its model's name when the job brought in more than one. */
export function SkippedRows({ files }: { files: SkippedFile[] }) {
  const { t } = useTranslation("app");
  const models = new Map<string, { model: string; files: SkippedFile[] }>();
  for (const file of files) {
    const group = models.get(file.print_id) ?? { model: file.model, files: [] };
    group.files.push(file);
    models.set(file.print_id, group);
  }
  const named = models.size > 1;
  return (
    <>
      {[...models.entries()].map(([printId, group]) => (
        <Box key={printId}>
          {named && (
            <Typography
              variant="caption"
              fontWeight={600}
              component="div"
              sx={{ px: 0.75, pt: 0.5, color: (theme) => theme.thingport.headingText }}
            >
              {group.model}
            </Typography>
          )}
          <Box component="ul" aria-label={group.model} sx={{ listStyle: "none", m: 0, p: 0 }}>
            {group.files.map((file) => (
              <Box
                component="li"
                key={file.id}
                sx={{ px: 0.75, py: 0.375, borderRadius: "6px", "&:hover": { bgcolor: "action.hover" } }}
              >
                <Typography variant="body2" sx={{ fontSize: "0.75rem", wordBreak: "break-word" }}>
                  {file.name}
                </Typography>
                <Typography variant="caption" color="text.secondary" component="div" sx={{ lineHeight: "16px" }}>
                  {t(`importQueue.skipped.reason.${REASON_KEY[file.reason] ?? "fetch"}`)}
                  {file.size !== null && ` · ${formatFileSize(file.size)}`}
                </Typography>
              </Box>
            ))}
          </Box>
        </Box>
      ))}
    </>
  );
}
