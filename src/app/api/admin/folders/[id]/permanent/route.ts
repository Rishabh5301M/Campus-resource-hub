import { NextRequest, NextResponse } from "next/server";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { getRequestIp, recordAuditLog } from "@/lib/audit";
import { query } from "@/lib/db";
import { findDriveAccount, permanentlyDeleteDriveFile } from "@/lib/drive";

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("admin");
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
    root_folder_id: string;
  }>(
    `SELECT account_name, drive_folder_id, name, folder_path, parent_drive_id, root_folder_id
     FROM drive_folders
     WHERE drive_folder_id = $1
       AND ($2::text IS NULL OR account_name = $2)
     LIMIT 1`,
    [id, accountNameParam || null]
  );

  if (targetRes.rows.length === 0) {
    return NextResponse.json({ error: "Folder not found" }, { status: 404 });
  }

  const target = targetRes.rows[0];

  let isConfiguredRoot = false;
  try {
    const account = findDriveAccount(target.account_name);
    isConfiguredRoot = account.rootFolderIds.includes(target.drive_folder_id);
  } catch {
    isConfiguredRoot = false;
  }

  if (
    target.parent_drive_id === null ||
    target.drive_folder_id === target.root_folder_id ||
    isConfiguredRoot
  ) {
    return NextResponse.json(
      { error: "Top-level root folders cannot be permanently deleted." },
      { status: 400 }
    );
  }

  try {
    const subtreeRes = await query<{ drive_folder_id: string }>(
      `WITH RECURSIVE folder_tree AS (
         SELECT drive_folder_id, account_name
         FROM drive_folders
         WHERE account_name = $1 AND drive_folder_id = $2
         UNION ALL
         SELECT df.drive_folder_id, df.account_name
         FROM drive_folders df
         JOIN folder_tree ft
           ON df.account_name = ft.account_name
          AND df.parent_drive_id = ft.drive_folder_id
       )
       SELECT drive_folder_id FROM folder_tree`,
      [target.account_name, target.drive_folder_id]
    );

    const folderIds = Array.from(
      new Set([
        target.drive_folder_id,
        ...subtreeRes.rows.map((r) => r.drive_folder_id),
      ])
    );

    const [, dbResult] = await Promise.all([
      permanentlyDeleteDriveFile({
        accountName: target.account_name,
        driveFileId: target.drive_folder_id,
      }),
      query<{
        deleted_resource_count: number;
        deleted_folder_count: number;
      }>(
        `WITH deleted_resources AS (
           DELETE FROM resources
           WHERE account_name = $1 AND parent_drive_id = ANY($2::text[])
           RETURNING id
         ),
         deleted_chunks AS (
           DELETE FROM resource_chunks
           WHERE resource_id IN (SELECT id FROM deleted_resources)
         ),
         deleted_votes AS (
           DELETE FROM votes
           WHERE resource_id IN (SELECT id FROM deleted_resources)
         ),
         deleted_comments AS (
           DELETE FROM comments
           WHERE resource_id IN (SELECT id FROM deleted_resources)
         ),
         deleted_folders AS (
           DELETE FROM drive_folders
           WHERE account_name = $1 AND drive_folder_id = ANY($2::text[])
           RETURNING drive_folder_id
         )
         SELECT
           (SELECT COUNT(*)::int FROM deleted_resources) AS deleted_resource_count,
           (SELECT COUNT(*)::int FROM deleted_folders) AS deleted_folder_count`,
        [target.account_name, folderIds]
      ),
    ]);

    const deletedResourcesCount = dbResult.rows[0]?.deleted_resource_count ?? 0;
    const deletedFoldersCount =
      dbResult.rows[0]?.deleted_folder_count ?? folderIds.length;

    await recordAuditLog({
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: auth.user.role,
      action: "folder.permanent_delete",
      targetType: "folder",
      targetId: target.drive_folder_id,
      targetLabel: target.folder_path || target.name,
      details: { deletedResourcesCount, deletedFoldersCount },
      ipAddress: getRequestIp(request),
    });

    return NextResponse.json({
      ok: true,
      permanent: true,
      deletedFolderId: target.drive_folder_id,
      deletedFolderIds: folderIds,
      deletedResourcesCount,
      deletedFoldersCount,
    });
  } catch (err) {
    console.error("[ADMIN FOLDER PERMANENT DELETE ERROR]", {
      folderId: target.drive_folder_id,
      err,
    });
    return NextResponse.json(
      { error: "Failed to permanently delete folder from Google Drive" },
      { status: 502 }
    );
  }
}
