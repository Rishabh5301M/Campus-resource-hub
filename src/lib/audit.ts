import type { NextRequest } from "next/server";
import { query } from "./db";

export type AuditAction =
  | "resource.rename"
  | "resource.soft_delete"
  | "resource.restore"
  | "resource.permanent_delete"
  | "resource.approve"
  | "resource.reject"
  | "resource.merge"
  | "folder.rename"
  | "folder.soft_delete"
  | "folder.restore"
  | "folder.permanent_delete"
  | "comment.delete"
  | "request.delete"
  | "user.role_change"
  | "bulk.action";

export interface AuditLogInput {
  actorUserId?: string | null;
  actorEmail: string;
  actorRole: string;
  action: AuditAction | string;
  targetType: string;
  targetId?: string | null;
  targetLabel?: string | null;
  details?: Record<string, unknown>;
  ipAddress?: string | null;
}

export function getRequestIp(
  request?: Request | NextRequest | null
): string | null {
  if (!request) return null;
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0]?.trim() || null;
  }
  return request.headers.get("x-real-ip")?.trim() || null;
}

/**
 * Records an admin or moderator action in `admin_audit_logs`.
 */
export async function recordAuditLog(input: AuditLogInput): Promise<void> {
  try {
    await query(
      `INSERT INTO admin_audit_logs (
         actor_user_id, actor_email, actor_role, action,
         target_type, target_id, target_label, details, ip_address
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
      [
        input.actorUserId || null,
        input.actorEmail,
        input.actorRole,
        input.action,
        input.targetType,
        input.targetId || null,
        input.targetLabel || null,
        JSON.stringify(input.details || {}),
        input.ipAddress || null,
      ]
    );
  } catch (err) {
    console.error("[AUDIT LOG ERROR]", {
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      err,
    });
  }
}
