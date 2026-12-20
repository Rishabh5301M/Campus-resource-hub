import { NextRequest, NextResponse } from "next/server";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { getRequestIp, recordAuditLog } from "@/lib/audit";
import { query } from "@/lib/db";
import { getOpenRequestsCount } from "@/lib/requests";

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("moderator");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const { id } = await context.params;
  const deleted = await query<{ id: string; title: string }>(
    `DELETE FROM note_requests WHERE id = $1 RETURNING id, title`,
    [id]
  );

  if (deleted.rows.length === 0) {
    return NextResponse.json({ error: "Request not found" }, { status: 404 });
  }

  await recordAuditLog({
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    actorRole: auth.user.role,
    action: "request.delete",
    targetType: "note_request",
    targetId: id,
    targetLabel: deleted.rows[0].title,
    ipAddress: getRequestIp(request),
  });

  const openCount = await getOpenRequestsCount();
  return NextResponse.json({ ok: true, id, openCount });
}
