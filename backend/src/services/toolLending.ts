// What a tool lets its users do with each other's shared entries: change them as a helper, and open the models they're
// about (a print queue's requests, for whoever prints them). Kept apart from toolsService, which reaches the import
// pipeline, so the social rules can read the lent models without importing it.

import { prisma } from "../db";
import { getToolsAccess } from "./settingsService";
import type { ToolManifest } from "./toolFormat";

/** A user reads at most this many lent models; past it, the newest entries' are the ones that count. */
const LENT_MAX = 5000;

export type SharedRules = { helpers: boolean; lendModels: boolean };

/** What the tool's metadata allows: only a repository tool's, which an admin installed after reading it. */
export function sharedRulesOf(tool: { source: string; parsed: ToolManifest }): SharedRules {
  const shared = tool.source === "repo" ? tool.parsed.shared : undefined;
  return { helpers: shared?.helpers ?? false, lendModels: shared?.lendModels ?? false };
}

async function canUseTools(userId: string): Promise<boolean> {
  const access = await getToolsAccess();
  if (access.audience === "everyone") return true;
  if (access.audience === "selected" && access.userIds.includes(userId)) return true;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  return user?.role === "ADMIN";
}

/**
 * The models lent to `userId` through tools: each about an entry its writer marked as lending, in a repository tool
 * that's switched on and lends models, whose writer's entries reach them; and each the writer's own, so nobody passes
 * on a model someone else shared with them. In a tool that offers helpers, only while the writer lets those people
 * change their entries: taking that back shuts the models at once, whatever the entries still say. Whether social
 * features are on is the caller's to check.
 */
export async function lentPrintIds(userId: string): Promise<string[]> {
  if (!(await canUseTools(userId))) return [];
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT d."printId" AS id
    FROM "ToolSharedData" d
    JOIN "Tool" t ON t.id = d."toolId"
    JOIN "Print" p ON p.id = d."printId" AND p."userId" = d."userId"
    LEFT JOIN "ToolAudience" a ON a."toolId" = d."toolId" AND a."userId" = d."userId"
    WHERE d.lends
      AND d."userId" <> ${userId}
      AND t.source = 'repo'
      AND t.enabled
      AND t.manifest #>> '{shared,lendModels}' = 'true'
      AND (a."userId" IS NULL OR ${userId} = ANY(a."userIds"))
      AND (
        t.manifest #>> '{shared,helpers}' IS DISTINCT FROM 'true'
        OR EXISTS (SELECT 1 FROM "ToolHelpers" h WHERE h."toolId" = d."toolId" AND h."userId" = d."userId")
      )
    GROUP BY d."printId"
    ORDER BY max(d."updatedAt") DESC
    LIMIT ${LENT_MAX}`;
  return rows.map((row) => row.id);
}
