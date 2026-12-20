import { NextRequest, NextResponse } from "next/server";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { getRequestIp, recordAuditLog } from "@/lib/audit";
import { query } from "@/lib/db";
import { untrashDriveFile } from "@/lib/drive";

const RESTORE_WINDOW_DAYS = 30;

export async function POST(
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
    parent_drive_id: string;
    title: string;
    file_name: string;
    deleted_at: string | null;
  }>(
    `SELECT id, account_name, drive_file_id, parent_drive_id, title, file_name, deleted_at
     FROM resources
     WHERE id = $1 AND is_deleted = TRUE
     LIMIT 1`,
    [id]
  );

  if (existingRes.rows.length === 0) {
    return NextResponse.json(
      { error: "Deleted resource not found" },
      { status: 404 }
    );
  }

  const existing = existingRes.rows[0];
  if (existing.deleted_at) {
    const deletedMs = new Date(existing.deleted_at).getTime();
    const ageDays = (Date.now() - deletedMs) / (1000 * 60 * 60 * 24);
    if (ageDays > RESTORE_WINDOW_DAYS) {
      return NextResponse.json(
        {
          error: `The ${RESTORE_WINDOW_DAYS}-day restore window has expired for this file.`,
        },
        { status: 410 }
      );
    }
  }

  try {
    // Find any soft-deleted ancestor folders so the restored file appears in Explorer
    const deletedAncestorsRes = await query<{
      drive_folder_id: string;
      name: string;
      parent_drive_id: string | null;
      root_folder_id: string;
      folder_path: string;
    }>(
      `WITH RECURSIVE ancestors AS (
         SELECT drive_folder_id, name, parent_drive_id, root_folder_id, folder_path, is_deleted
         FROM drive_folders
         WHERE account_name = $1 AND drive_folder_id = $2
         UNION ALL
         SELECT df.drive_folder_id, df.name, df.parent_drive_id, df.root_folder_id, df.folder_path, df.is_deleted
         FROM drive_folders df
         JOIN ancestors a
           ON df.account_name = $1
          AND df.drive_folder_id = a.parent_drive_id
       )
       SELECT drive_folder_id, name, parent_drive_id, root_folder_id, folder_path
       FROM ancestors
       WHERE is_deleted = TRUE`,
      [existing.account_name, existing.parent_drive_id]
    );

    const ancestorIds = deletedAncestorsRes.rows.map((r) => r.drive_folder_id);

    await Promise.all([
      untrashDriveFile({
        accountName: existing.account_name,
        driveFileId: existing.drive_file_id,
      }),
      ...ancestorIds.map((folderId) =>
        untrashDriveFile({
          accountName: existing.account_name,
          driveFileId: folderId,
        })
      ),
    ]);

    if (ancestorIds.length > 0) {
      await query(
        `UPDATE drive_folders
         SET is_deleted = FALSE,
             deleted_at = NULL,
             deleted_by_user_id = NULL,
             updated_at = NOW()
         WHERE account_name = $1 AND drive_folder_id = ANY($2::text[])`,
        [existing.account_name, ancestorIds]
      );
    }

    await query(
      `UPDATE resources
       SET is_deleted = FALSE,
           deleted_at = NULL,
           deleted_by_user_id = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [id]
    );

    await recordAuditLog({
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: auth.user.role,
      action: "resource.restore",
      targetType: "resource",
      targetId: id,
      targetLabel: existing.file_name,
      details: {
        title: existing.title,
        restoredAncestorFolders: ancestorIds.length,
      },
      ipAddress: getRequestIp(request),
    });

    return NextResponse.json({
      ok: true,
      id,
      accountName: existing.account_name,
      restoredFolders: deletedAncestorsRes.rows.map((f) => ({
        id: f.drive_folder_id,
        name: f.name,
        parentId: f.parent_drive_id,
        rootFolderId: f.root_folder_id,
        path: f.folder_path || f.name,
      })),
    });
  } catch (err) {
    console.error("[ADMIN RESTORE ERROR]", { resourceId: id, err });
    return NextResponse.json(
      { error: "Failed to restore file from Google Drive Trash" },
      { status: 502 }
    );
  }
}
