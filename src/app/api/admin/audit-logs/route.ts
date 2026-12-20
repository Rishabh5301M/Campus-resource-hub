import { NextResponse } from "next/server";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { query } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireRole("moderator");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const res = await query<{
    id: string;
    actor_email: string;
    actor_role: string;
    action: string;
    target_type: string;
    target_id: string | null;
    target_label: string | null;
    details: Record<string, unknown>;
    ip_address: string | null;
    created_at: string;
  }>(
    `SELECT
       id, actor_email, actor_role, action, target_type,
       target_id, target_label, details, ip_address, created_at
     FROM admin_audit_logs
     ORDER BY created_at DESC
     LIMIT 200`
  );

  return NextResponse.json({ logs: res.rows });
}
