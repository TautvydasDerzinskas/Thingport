import React from "react";
import { useTranslation } from "react-i18next";
import Stack from "@mui/material/Stack";
import Paper from "@mui/material/Paper";
import Box from "@mui/material/Box";
import Alert from "@mui/material/Alert";
import Chip from "@mui/material/Chip";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import Select from "@mui/material/Select";
import MenuItem from "@mui/material/MenuItem";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import { UnauthorizedError } from "../../api/client";
import { adminApi, type AdminUser, type LogAction, type LogEntry } from "../../api/admin";
import { skipReasonKey } from "../../components/importQueue/skipReason";
import { TableRowSkeletons } from "../../components/ListSkeleton";
import { isProviderId, MANIFESTS } from "../../providers/index.generated";

type Props = {
  onUnauthorized?: () => void;
};

type ActionColor = "success" | "error" | "info" | "warning" | "default";

const ACTION_COLORS: Record<LogAction, ActionColor> = {
  user_logged_in: "success",
  user_logged_out: "default",
  password_reset_requested: "default",
  password_reset: "warning",
  api_token_generated: "warning",
  api_token_revoked: "default",
  // Can turn on a tool that writes.
  api_token_mcp_tools_changed: "warning",
  api_token_rest_scopes_changed: "warning",
  mcp_access_changed: "warning",
  file_reuse_changed: "info",
  license_files_changed: "info",
  file_reuse_backfill_started: "info",
  // Can delete photos for good.
  storage_cleanup_started: "warning",
  storage_file_changed: "warning",
  photos_per_model_changed: "info",
  import_supporting_files_changed: "info",
  custom_widgets_changed: "warning",
  tool_installed: "info",
  tool_availability_changed: "warning",
  // Takes the data it kept for everyone with it.
  tool_uninstalled: "error",
  tools_access_changed: "warning",
  user_invited: "info",
  authors_linked: "success",
  descriptions_refetched: "warning",
  model_uploaded: "info",
  model_imported: "info",
  import_completed: "info",
  model_edited: "warning",
  model_reimported: "info",
  model_linked: "info",
  site_link_added: "info",
  site_link_removed: "warning",
  model_published: "success",
  model_deleted: "error",
  models_merged: "warning",
  models_repaired: "warning",
  model_copied: "success",
  collection_created: "success",
  collection_edited: "warning",
  collection_sharing_changed: "warning",
  collection_deleted: "error",
  collections_merged: "warning",
  collection_item_added: "info",
  collection_item_removed: "default",
  collection_sync_enabled: "info",
  collection_sync_disabled: "default",
  ai_categorization_run: "info",
  ai_description_run: "info",
  tag_deleted: "error",
  tags_merged: "warning",
  user_role_changed: "warning",
  user_deleted: "error",
  user_models_deleted: "error",
  provider_toggled: "warning",
  sign_in_connected: "info",
  sign_in_disconnected: "default",
  grab_connected: "info",
  grab_disconnected: "default",
  social_settings_changed: "warning",
  achievement_settings_changed: "warning",
  share_link_settings_changed: "warning",
  share_link_created: "info",
  share_link_deleted: "error",
  chat_room_created: "info",
  chat_room_edited: "default",
  chat_room_deleted: "error",
  federation_settings_changed: "warning",
  federation_requested: "info",
  federation_approved: "info",
  federation_declined: "default",
  federation_paused: "warning",
  federation_resumed: "info",
  federation_disconnected: "warning",
  federation_blocked: "error",
  federation_unblocked: "default",
  federation_user_requested: "info",
  backup_created: "success",
  // Holds everyone's account.
  backup_downloaded: "warning",
  backup_deleted: "error",
  backup_uploaded: "info",
  // Everything goes back to the backup's moment.
  backup_restored: "error",
  backup_settings_changed: "warning",
  backup_place_added: "warning",
  backup_place_changed: "warning",
  backup_place_removed: "warning",
  migration_prepared: "default",
  migration_started: "warning",
  migration_export_created: "warning",
  migration_export_revoked: "default",
  migration_export_read: "warning",
};

/** The kinds a "Supporting files" clean-up was given, from its log entry's details. */
function supportingKinds(details: unknown): string[] {
  const kinds = (details as { kinds?: unknown } | null)?.kinds;
  return Array.isArray(kinds) ? kinds.filter((kind): kind is string => typeof kind === "string") : [];
}

function isoDateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function defaultFromDate(): string {
  const d = new Date();
  d.setDate(d.getDate() - 7);
  return isoDateOnly(d);
}

/** One entry per action, not per file: a batch import is a single row. */
export default function LogsPage({ onUnauthorized }: Props) {
  const { t, i18n } = useTranslation(["app", "common"]);
  const [users, setUsers] = React.useState<AdminUser[]>([]);
  const [logs, setLogs] = React.useState<LogEntry[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [userId, setUserId] = React.useState("");
  const [from, setFrom] = React.useState(defaultFromDate());
  const [to, setTo] = React.useState("");

  React.useEffect(() => {
    adminApi
      .listUsers()
      .then(setUsers)
      .catch(() => undefined);
  }, []);

  const loadLogs = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await adminApi.listLogs({
        userId: userId || undefined,
        from: from || undefined,
        to: to || undefined,
      });
      setLogs(result);
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else setError(t("adminSettings.logs.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [userId, from, to, onUnauthorized, t]);

  React.useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const formatDetails = (log: LogEntry): string => {
    const d = log.details;
    switch (log.action) {
      case "user_logged_in":
        return typeof d.provider === "string" ? t("adminSettings.logs.viaProvider", { provider: d.provider }) : "";
      case "sign_in_connected":
      case "sign_in_disconnected":
        return typeof d.provider === "string" ? d.provider : "";
      case "model_uploaded":
      case "model_imported":
      case "model_deleted":
      case "model_copied":
      case "collection_created":
      case "collection_edited":
      case "collection_sharing_changed":
      case "collection_deleted":
      case "collection_item_added":
      case "collection_item_removed":
      case "collection_sync_enabled":
      case "collection_sync_disabled":
      case "share_link_created":
      case "share_link_deleted":
        return typeof d.name === "string" ? d.name : "";
      case "user_invited":
        return typeof d.email === "string" ? d.email : "";
      case "social_settings_changed":
        // One change can carry both.
        return [
          typeof d.enabled === "boolean"
            ? t(d.enabled ? "adminSettings.logs.socialOn" : "adminSettings.logs.socialOff")
            : null,
          typeof d.chats === "boolean"
            ? t(d.chats ? "adminSettings.logs.chatsOn" : "adminSettings.logs.chatsOff")
            : null,
        ]
          .filter(Boolean)
          .join(" · ");
      case "achievement_settings_changed":
        return typeof d.enabled === "boolean"
          ? t(d.enabled ? "adminSettings.logs.achievementsOn" : "adminSettings.logs.achievementsOff")
          : "";
      case "share_link_settings_changed":
        return typeof d.enabled === "boolean"
          ? t(d.enabled ? "adminSettings.logs.shareLinksOn" : "adminSettings.logs.shareLinksOff")
          : "";
      case "chat_room_created":
      case "chat_room_edited":
      case "chat_room_deleted":
        return typeof d.name === "string" ? d.name : "";
      case "storage_cleanup_started":
        return Array.isArray(d.tasks)
          ? d.tasks
              .filter((task): task is string => typeof task === "string")
              .map((task) =>
                task === "photos" && typeof d.keep_photos === "number"
                  ? t("adminSettings.logs.photosTrimmed", { count: d.keep_photos })
                  : task === "supporting" && supportingKinds(d.supporting).length
                    ? t("adminSettings.logs.supportingFiles", {
                        kinds: supportingKinds(d.supporting)
                          .map((kind) => t(`adminSettings.freeSpace.supporting.kinds.${kind}`, { defaultValue: kind }))
                          .join(", "),
                      })
                    : t(`adminSettings.freeSpace.tasks.${task}.title`),
              )
              .join(" · ")
          : "";
      case "storage_file_changed": {
        if (typeof d.action !== "string" || typeof d.file !== "string") return "";
        // A restore that didn't bring the file says what came of it instead.
        const said =
          d.action === "restore" && d.done === false
            ? d.waiting === true
              ? "restoreWaiting"
              : "restoreLeft"
            : d.action;
        return t(`adminSettings.logs.storedFile.${said}`, {
          name: d.file,
          model: typeof d.model === "string" ? d.model : "",
          reason: typeof d.reason === "string" ? t(skipReasonKey(d.reason)) : "",
          defaultValue: d.file,
        });
      }
      case "photos_per_model_changed":
        return typeof d.keep === "number"
          ? t("adminSettings.logs.photosKept", { count: d.keep })
          : t("adminSettings.logs.photosKeptAll");
      case "import_supporting_files_changed":
        if (d.limit === "off" || d.limit === "any") return t(`adminSettings.siteFilesLimit.${d.limit}`);
        return typeof d.limit === "number" ? t("adminSettings.siteFilesLimit.megabytes", { size: d.limit }) : "";
      case "license_files_changed":
        return typeof d.enabled === "boolean"
          ? t(d.enabled ? "adminSettings.logs.licenseFilesOn" : "adminSettings.logs.licenseFilesOff")
          : "";
      case "federation_settings_changed":
        return typeof d.enabled === "boolean"
          ? t(d.enabled ? "adminSettings.logs.federationOn" : "adminSettings.logs.federationOff")
          : "";
      case "federation_requested":
      case "federation_approved":
      case "federation_declined":
      case "federation_paused":
      case "federation_resumed":
      case "federation_disconnected":
      case "federation_blocked":
      case "federation_unblocked":
        return typeof d.origin === "string" ? d.origin : "";
      case "federation_user_requested":
        return typeof d.handle === "string" ? d.handle : "";
      case "migration_prepared":
        return typeof d.dump === "string" ? d.dump : typeof d.address === "string" ? d.address : "";
      case "migration_started":
        if (d.source === "manyfold") return t("adminSettings.logs.migrationManyfold");
        return typeof d.people === "number" ? t("adminSettings.logs.migrationPeople", { count: d.people }) : "";
      case "descriptions_refetched":
        return t("adminSettings.logs.descriptionsRefetched", {
          email: typeof d.email === "string" ? d.email : "",
          updated: typeof d.updated === "number" ? d.updated : 0,
          total: typeof d.total === "number" ? d.total : 0,
        });
      case "authors_linked":
        return t("adminSettings.logs.authorsLinked", { count: typeof d.linked === "number" ? d.linked : 0 });
      case "model_edited":
        return typeof d.field === "string" ? t("adminSettings.logs.editedField", { field: d.field }) : "";
      case "model_reimported":
      case "model_linked":
        return typeof d.source_url === "string" ? d.source_url : "";
      case "site_link_added":
      case "site_link_removed":
      case "model_published":
        // The model's name too: two models can link to the same page.
        return [d.name, d.url].filter((part): part is string => typeof part === "string" && part !== "").join(" · ");
      case "models_repaired": {
        // The run's own word for what it did, rather than the action as it is stored.
        const repairActions: Record<string, string> = {
          reimport: t("missingFiles.actions.reimport.title"),
          delete: t("missingFiles.actions.delete.title"),
          restore: t("missingFiles.supporting.actions.restore.title"),
          remove: t("missingFiles.supporting.actions.remove.title"),
        };
        return t("adminSettings.logs.repairSummary", {
          action: typeof d.action === "string" ? (repairActions[d.action] ?? "") : "",
          repaired: typeof d.repaired === "number" ? d.repaired : 0,
          deleted: typeof d.deleted === "number" ? d.deleted : 0,
          failed: typeof d.failed === "number" ? d.failed : 0,
        });
      }
      case "import_completed": {
        const provider = typeof d.provider === "string" ? d.provider : "";
        const label = typeof d.sourceLabel === "string" && d.sourceLabel ? d.sourceLabel : provider;
        const imported = typeof d.imported === "number" ? d.imported : 0;
        const failed = typeof d.failed === "number" ? d.failed : 0;
        return t("adminSettings.logs.importSummary", { label, imported, failed });
      }
      case "user_role_changed":
        return t(d.role === "ADMIN" ? "adminSettings.logs.userPromoted" : "adminSettings.logs.userDemoted", {
          email: typeof d.email === "string" ? d.email : "",
        });
      case "provider_toggled": {
        const provider =
          typeof d.provider === "string" ? (isProviderId(d.provider) ? MANIFESTS[d.provider].name : d.provider) : "";
        return t(d.enabled ? "adminSettings.logs.providerOn" : "adminSettings.logs.providerOff", { provider });
      }
      case "user_deleted":
      case "user_models_deleted":
        return t(
          log.action === "user_deleted" ? "adminSettings.logs.userDeleted" : "adminSettings.logs.userModelsDeleted",
          {
            email: typeof d.email === "string" ? d.email : "",
            count: typeof d.models === "number" ? d.models : 0,
          },
        );
      case "collections_merged":
      case "tags_merged":
      case "models_merged":
        return t("adminSettings.logs.merged", {
          name: typeof d.name === "string" ? d.name : "",
          merged: Array.isArray(d.merged) ? d.merged.join(", ") : "",
        });
      case "tag_deleted":
        return t("adminSettings.logs.tagDeleted", {
          name: typeof d.name === "string" ? d.name : "",
          count: typeof d.models === "number" ? d.models : 0,
        });
      case "ai_categorization_run":
      case "ai_description_run": {
        const count = (key: string) => (typeof d[key] === "number" ? d[key] : 0);
        const summary = t("adminSettings.logs.aiRunSummary", {
          done: count("done"),
          total: count("total"),
          suggested: count("suggested"),
          applied: count("applied"),
          failed: count("failed"),
        });
        return d.cancelled === true ? `${summary} ${t("adminSettings.logs.aiRunStopped")}` : summary;
      }
      default:
        return "";
    }
  };

  return (
    <Stack spacing={3}>
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" useFlexGap>
          <FormControl size="small" sx={{ minWidth: 220 }}>
            <InputLabel id="logs-user-select-label">{t("adminSettings.logs.userLabel")}</InputLabel>
            <Select
              labelId="logs-user-select-label"
              label={t("adminSettings.logs.userLabel")}
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
            >
              <MenuItem value="">{t("adminSettings.logs.allUsers")}</MenuItem>
              {users.map((u) => (
                <MenuItem key={u.id} value={u.id}>
                  {u.display_name} ({u.email})
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          <TextField
            size="small"
            type="date"
            label={t("adminSettings.logs.fromLabel")}
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            slotProps={{ inputLabel: { shrink: true } }}
          />
          <TextField
            size="small"
            type="date"
            label={t("adminSettings.logs.toLabel")}
            value={to}
            onChange={(e) => setTo(e.target.value)}
            slotProps={{ inputLabel: { shrink: true } }}
          />
        </Stack>
      </Paper>

      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {!loading && logs.length === 0 ? (
        <Paper variant="outlined" sx={{ p: 3 }}>
          <Typography variant="body2" color="text.secondary">
            {t("adminSettings.logs.empty")}
          </Typography>
        </Paper>
      ) : (
        <Paper variant="outlined">
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>{t("adminSettings.logs.columnDate")}</TableCell>
                  <TableCell>{t("adminSettings.logs.columnUser")}</TableCell>
                  <TableCell>{t("adminSettings.logs.columnAction")}</TableCell>
                  <TableCell>{t("adminSettings.logs.columnDetails")}</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {loading ? (
                  <TableRowSkeletons rows={8} columns={4} />
                ) : (
                  logs.map((log) => (
                    <TableRow key={log.id} hover>
                      <TableCell>{new Date(log.created_at).toLocaleString(i18n.language)}</TableCell>
                      <TableCell>
                        <Box>
                          <Typography variant="body2">{log.user_display_name}</Typography>
                          <Typography variant="caption" color="text.secondary">
                            {log.user_email}
                          </Typography>
                        </Box>
                      </TableCell>
                      <TableCell>
                        <Chip
                          label={t(`adminSettings.logs.action.${log.action}`)}
                          size="small"
                          color={ACTION_COLORS[log.action] ?? "default"}
                        />
                      </TableCell>
                      <TableCell>{formatDetails(log)}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableContainer>
        </Paper>
      )}
    </Stack>
  );
}
