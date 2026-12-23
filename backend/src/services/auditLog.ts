import type { Prisma } from "@prisma/client";
import { prisma } from "../db";

export type LogAction =
  | "user_logged_in"
  | "user_logged_out"
  | "password_reset_requested"
  | "password_reset"
  | "api_token_generated"
  | "api_token_revoked"
  | "api_token_mcp_tools_changed"
  | "api_token_rest_scopes_changed"
  | "mcp_access_changed"
  | "file_reuse_changed"
  | "file_reuse_backfill_started"
  | "storage_cleanup_started"
  | "storage_file_changed"
  | "backup_created"
  | "backup_downloaded"
  | "backup_deleted"
  | "backup_uploaded"
  | "backup_restored"
  | "backup_settings_changed"
  | "backup_place_added"
  | "backup_place_changed"
  | "backup_place_removed"
  | "photos_per_model_changed"
  | "import_supporting_files_changed"
  | "license_files_changed"
  | "custom_widgets_changed"
  | "tool_installed"
  | "tool_availability_changed"
  | "tool_uninstalled"
  | "tools_access_changed"
  | "user_invited"
  | "model_uploaded"
  | "model_imported"
  | "import_completed"
  | "model_edited"
  | "model_reimported"
  | "model_linked"
  | "site_link_added"
  | "site_link_removed"
  | "model_published"
  | "model_deleted"
  | "models_merged"
  | "models_repaired"
  | "model_copied"
  | "collection_created"
  | "collection_edited"
  | "collection_sharing_changed"
  | "collection_deleted"
  | "collections_merged"
  | "collection_item_added"
  | "collection_item_removed"
  | "collection_sync_enabled"
  | "collection_sync_disabled"
  | "ai_categorization_run"
  | "ai_description_run"
  | "tag_deleted"
  | "tags_merged"
  | "user_role_changed"
  | "user_deleted"
  | "user_models_deleted"
  | "provider_toggled"
  | "sign_in_connected"
  | "sign_in_disconnected"
  | "grab_connected"
  | "grab_disconnected"
  | "social_settings_changed"
  | "achievement_settings_changed"
  | "share_link_settings_changed"
  | "share_link_created"
  | "share_link_deleted"
  | "chat_room_created"
  | "chat_room_edited"
  | "chat_room_deleted"
  | "federation_settings_changed"
  | "federation_requested"
  | "federation_user_requested"
  | "federation_approved"
  | "federation_declined"
  | "federation_paused"
  | "federation_resumed"
  | "federation_disconnected"
  | "federation_blocked"
  | "federation_unblocked"
  | "migration_prepared"
  | "migration_started"
  | "migration_export_created"
  | "migration_export_revoked"
  | "migration_export_read";

/** Fire-and-forget: a logging failure must never break the action it records. */
export async function createLog(params: {
  userId: string;
  action: LogAction;
  targetId?: string | null;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    await prisma.log.create({
      data: {
        userId: params.userId,
        action: params.action,
        targetId: params.targetId ?? null,
        details: (params.details ?? {}) as Prisma.InputJsonValue,
      },
    });
  } catch (err) {
    console.error("[auditLog] Failed to write log entry:", err);
  }
}
