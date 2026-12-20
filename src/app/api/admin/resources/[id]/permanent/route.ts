import { NextRequest, NextResponse } from "next/server";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { getRequestIp, recordAuditLog } from "@/lib/audit";
import { query } from "@/lib/db";
import { permanentlyDeleteDriveFile } from "@/lib/drive";

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("admin");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const { id } = await context.params;
  const existingRes = await query<{
    id: string;
    account_name: string;
    drive_file_id: string;
    title: string;
    file_name: string;
  }>(
    `SELECT id, account_name, drive_file_id, title, file_name
     FROM resources
     WHERE id = $1
     LIMIT 1`,
    [id]
  );

  if (existingRes.rows.length === 0) {
    return NextResponse.json({ error: "Resource not found" }, { status: 404 });
  }

  const existing = existingRes.rows[0];

  try {
    await Promise.all([
      permanentlyDeleteDriveFile({
        accountName: existing.account_name,
        driveFileId: existing.drive_file_id,
      }),
      query(`DELETE FROM resources WHERE id = $1`, [id]),
    ]);

    await recordAuditLog({
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: auth.user.role,
      action: "resource.permanent_delete",
      targetType: "resource",
      targetId: id,
      targetLabel: existing.file_name,
      details: { title: existing.title, driveFileId: existing.drive_file_id },
      ipAddress: getRequestIp(request),
    });

    return NextResponse.json({ ok: true, id, permanent: true });
  } catch (err) {
    console.error("[ADMIN PERMANENT DELETE ERROR]", { resourceId: id, err });
    return NextResponse.json(
      { error: "Failed to permanently delete file from Google Drive" },
      { status: 502 }
    );
  }
}
