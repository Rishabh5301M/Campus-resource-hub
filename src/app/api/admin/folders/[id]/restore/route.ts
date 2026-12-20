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
  const accountNameParam = new URL(request.url).searchParams
    .get("accountName")
    ?.trim();

  const targetRes = await query<{
    account_name: string;
    drive_folder_id: string;
    name: string;
    folder_path: string;
    parent_drive_id: string | null;
    deleted_at: string | null;
  }>(
    `SELECT account_name, drive_folder_id, name, folder_path, parent_drive_id, deleted_at
     FROM drive_folders
     WHERE drive_folder_id = $1
       AND is_deleted = TRUE
       AND ($2::text IS NULL OR account_name = $2)
     LIMIT 1`,
    [id, accountNameParam || null]
  );

  if (targetRes.rows.length === 0) {
    return NextResponse.json(
      { error: "Deleted folder not found" },
      { status: 404 }
    );
  }

  const target = targetRes.rows[0];
  if (target.deleted_at) {
    const deletedMs = new Date(target.deleted_at).getTime();
    const ageDays = (Date.now() - deletedMs) / (1000 * 60 * 60 * 24);
    if (ageDays > RESTORE_WINDOW_DAYS) {
      return NextResponse.json(
        {
          error: `The ${RESTORE_WINDOW_DAYS}-day restore window has expired for this folder.`,
        },
        { status: 410 }
      );
    }
  }

  try {
    const [ancestorsRes, descendantsRes] = await Promise.all([
      query<{
        drive_folder_id: string;
        name: string;
        parent_drive_id: string | null;
        root_folder_id: string;
        folder_path: string;
      }>(
        `WITH RECURSIVE anc AS (
           SELECT drive_folder_id, name, parent_drive_id, root_folder_id, folder_path, is_deleted
           FROM drive_folders
           WHERE account_name = $1 AND drive_folder_id = $2
           UNION ALL
           SELECT df.drive_folder_id, df.name, df.parent_drive_id, df.root_folder_id, df.folder_path, df.is_deleted
           FROM drive_folders df
           JOIN anc a
             ON df.account_name = $1
            AND df.drive_folder_id = a.parent_drive_id
         )
         SELECT drive_folder_id, name, parent_drive_id, root_folder_id, folder_path
         FROM anc
         WHERE is_deleted = TRUE AND drive_folder_id <> $2`,
        [target.account_name, target.drive_folder_id]
      ),
      query<{
        drive_folder_id: string;
        name: string;
        parent_drive_id: string | null;
        root_folder_id: string;
        folder_path: string;
      }>(
        `WITH RECURSIVE sub AS (
           SELECT drive_folder_id, name, parent_drive_id, root_folder_id, folder_path, is_deleted
           FROM drive_folders
           WHERE account_name = $1 AND drive_folder_id = $2
           UNION ALL
           SELECT df.drive_folder_id, df.name, df.parent_drive_id, df.root_folder_id, df.folder_path, df.is_deleted
           FROM drive_folders df
           JOIN sub s
             ON df.account_name = $1
            AND df.parent_drive_id = s.drive_folder_id
         )
         SELECT drive_folder_id, name, parent_drive_id, root_folder_id, folder_path
         FROM sub
         WHERE is_deleted = TRUE`,
        [target.account_name, target.drive_folder_id]
      ),
    ]);

    const folderRowsToRestore = [
      ...ancestorsRes.rows,
      ...descendantsRes.rows,
    ];
    const folderIdsToRestore = Array.from(
      new Set([
        target.drive_folder_id,
        ...folderRowsToRestore.map((f) => f.drive_folder_id),
      ])
    );

    // Untrash target folder and any soft-deleted ancestors in Drive
    const driveUntrashIds = Array.from(
      new Set([
        target.drive_folder_id,
        ...ancestorsRes.rows.map((a) => a.drive_folder_id),
      ])
    );
    await Promise.all(
      driveUntrashIds.map((fid) =>
        untrashDriveFile({
          accountName: target.account_name,
          driveFileId: fid,
        })
      )
    );

    const dbRestoreRes = await query<{ restored_resources_count: number }>(
      `WITH restored_folders AS (
         UPDATE drive_folders
         SET is_deleted = FALSE,
             deleted_at = NULL,
             deleted_by_user_id = NULL,
             updated_at = NOW()
         WHERE account_name = $1
           AND drive_folder_id = ANY($2::text[])
         RETURNING drive_folder_id
       ),
       restored_resources AS (
         UPDATE resources
         SET is_deleted = FALSE,
             deleted_at = NULL,
             deleted_by_user_id = NULL,
             updated_at = NOW()
         WHERE account_name = $1
           AND parent_drive_id = ANY($2::text[])
           AND is_deleted = TRUE
         RETURNING id
       )
       SELECT (SELECT COUNT(*)::int FROM restored_resources) AS restored_resources_count`,
      [target.account_name, folderIdsToRestore]
    );

    const restoredResourcesCount =
      dbRestoreRes.rows[0]?.restored_resources_count ?? 0;

    await recordAuditLog({
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: auth.user.role,
      action: "folder.restore",
      targetType: "folder",
      targetId: target.drive_folder_id,
      targetLabel: target.folder_path || target.name,
      details: {
        restoredFoldersCount: folderIdsToRestore.length,
        restoredResourcesCount,
      },
      ipAddress: getRequestIp(request),
    });

    return NextResponse.json({
      ok: true,
      accountName: target.account_name,
      restoredFolders: folderRowsToRestore.map((f) => ({
        id: f.drive_folder_id,
        name: f.name,
        parentId: f.parent_drive_id,
        rootFolderId: f.root_folder_id,
        path: f.folder_path || f.name,
      })),
      restoredResourcesCount,
    });
  } catch (err) {
    console.error("[ADMIN FOLDER RESTORE ERROR]", {
      folderId: target.drive_folder_id,
      err,
    });
    return NextResponse.json(
      { error: "Failed to restore folder from Google Drive Trash" },
      { status: 502 }
    );
  }
}
