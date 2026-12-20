import { NextRequest, NextResponse } from "next/server";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { getRequestIp, recordAuditLog } from "@/lib/audit";
import { query } from "@/lib/db";

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("moderator");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const { id } = await context.params;
  const deleted = await query<{
    id: string;
    body: string;
    resource_id: string;
  }>(
    `DELETE FROM comments WHERE id = $1 RETURNING id, body, resource_id`,
    [id]
  );

  if (deleted.rows.length === 0) {
    return NextResponse.json({ error: "Comment not found" }, { status: 404 });
  }

  await recordAuditLog({
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    actorRole: auth.user.role,
    action: "comment.delete",
    targetType: "comment",
    targetId: id,
    targetLabel: deleted.rows[0].body.slice(0, 80),
    details: { resourceId: deleted.rows[0].resource_id },
    ipAddress: getRequestIp(request),
  });

  return NextResponse.json({ ok: true, id });
}
