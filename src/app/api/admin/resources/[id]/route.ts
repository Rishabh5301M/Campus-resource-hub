import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { getRequestIp, recordAuditLog } from "@/lib/audit";
import { query } from "@/lib/db";
import { renameDriveFile, trashDriveFile } from "@/lib/drive";

const renameSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "File title cannot be empty")
    .max(200, "File title is too long")
    .refine((val) => !/[\\/]/.test(val), "Title cannot contain slashes"),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("moderator");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = renameSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid file name" },
      { status: 400 }
    );
  }

  const existingRes = await query<{
    id: string;
    account_name: string;
    drive_file_id: string;
    file_name: string;
  }>(
    `SELECT id, account_name, drive_file_id, file_name
     FROM resources
     WHERE id = $1 AND is_deleted = FALSE
     LIMIT 1`,
    [id]
  );

  if (existingRes.rows.length === 0) {
    return NextResponse.json({ error: "Resource not found" }, { status: 404 });
  }

  const existing = existingRes.rows[0];
  const origExt = path.extname(existing.file_name);
  const requested = parsed.data.title;

  const newFileName =
    origExt && !requested.toLowerCase().endsWith(origExt.toLowerCase())
      ? `${requested}${origExt}`
      : requested;

  const newTitle =
    origExt && newFileName.toLowerCase().endsWith(origExt.toLowerCase())
      ? newFileName.slice(0, -origExt.length)
      : newFileName;

  try {
    const updatedDrive = await renameDriveFile({
      accountName: existing.account_name,
      driveFileId: existing.drive_file_id,
      newName: newFileName,
    });

    const dbUpdated = await query<{
      id: string;
      title: string;
      file_name: string;
      drive_modified_at: string;
    }>(
      `UPDATE resources
       SET title = $2,
           file_name = $3,
           drive_modified_at = $4,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, title, file_name, drive_modified_at`,
      [id, newTitle, updatedDrive.name, updatedDrive.modifiedTime]
    );

    await recordAuditLog({
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: auth.user.role,
      action: "resource.rename",
      targetType: "resource",
      targetId: id,
      targetLabel: dbUpdated.rows[0].file_name,
      details: {
        previousFileName: existing.file_name,
        newTitle: dbUpdated.rows[0].title,
        newFileName: dbUpdated.rows[0].file_name,
      },
      ipAddress: getRequestIp(request),
    });

    return NextResponse.json({ resource: dbUpdated.rows[0] });
  } catch (err) {
    console.error("[ADMIN RENAME ERROR]", { resourceId: id, err });
    return NextResponse.json(
      { error: "Failed to rename file in Google Drive" },
      { status: 502 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("moderator");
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
     WHERE id = $1 AND is_deleted = FALSE
     LIMIT 1`,
    [id]
  );

  if (existingRes.rows.length === 0) {
    return NextResponse.json({ error: "Resource not found" }, { status: 404 });
  }

  const existing = existingRes.rows[0];

  try {
    // Soft-delete in Supabase (preserving 30-day restore window) & move to Drive Trash in parallel
    await Promise.all([
      trashDriveFile({
        accountName: existing.account_name,
        driveFileId: existing.drive_file_id,
      }),
      query(
        `UPDATE resources
         SET is_deleted = TRUE,
             deleted_at = NOW(),
             deleted_by_user_id = $2,
             updated_at = NOW()
         WHERE id = $1`,
        [id, auth.user.id]
      ),
    ]);

    await recordAuditLog({
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: auth.user.role,
      action: "resource.soft_delete",
      targetType: "resource",
      targetId: id,
      targetLabel: existing.file_name,
      details: { title: existing.title, driveFileId: existing.drive_file_id },
      ipAddress: getRequestIp(request),
    });

    return NextResponse.json({ ok: true, id, softDeleted: true });
  } catch (err) {
    console.error("[ADMIN DELETE ERROR]", { resourceId: id, err });
    return NextResponse.json(
      { error: "Failed to move file to Google Drive Trash" },
      { status: 502 }
    );
  }
}
