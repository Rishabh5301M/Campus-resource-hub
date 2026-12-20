import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { getRequestIp, recordAuditLog } from "@/lib/audit";
import { query } from "@/lib/db";
import { findDriveAccount, renameDriveFile, trashDriveFile } from "@/lib/drive";

const renameFolderSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Folder name cannot be empty")
    .max(200, "Folder name is too long")
    .refine((val) => !/[\\/]/.test(val), "Folder name cannot contain slashes"),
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
  const accountNameParam = new URL(request.url).searchParams
    .get("accountName")
    ?.trim();

  const body = await request.json().catch(() => null);
  const parsed = renameFolderSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid folder name" },
      { status: 400 }
    );
  }

  const targetRes = await query<{
    account_name: string;
    drive_folder_id: string;
    name: string;
    folder_path: string;
  }>(
    `SELECT account_name, drive_folder_id, name, folder_path
     FROM drive_folders
     WHERE drive_folder_id = $1
       AND is_deleted = FALSE
       AND ($2::text IS NULL OR account_name = $2)
     LIMIT 1`,
    [id, accountNameParam || null]
  );

  if (targetRes.rows.length === 0) {
    return NextResponse.json({ error: "Folder not found" }, { status: 404 });
  }

  const target = targetRes.rows[0];
  const requestedName = parsed.data.name;

  try {
    const updatedDrive = await renameDriveFile({
      accountName: target.account_name,
      driveFileId: target.drive_folder_id,
      newName: requestedName,
    });

    const newName = updatedDrive.name || requestedName;
    const oldPath = target.folder_path || target.name;
    const segments = oldPath.split(" / ");
    segments[segments.length - 1] = newName;
    const newPath = segments.join(" / ");
    const oldPrefix = `${oldPath} / `;

    // Update target folder name + folder_path AND rewrite folder_path prefix
    // for all nested subfolders inside it without touching sibling folders.
    const updatedRows = await query<{
      drive_folder_id: string;
      name: string;
      folder_path: string;
    }>(
      `UPDATE drive_folders
       SET name = CASE
             WHEN drive_folder_id = $2 THEN $3
             ELSE name
           END,
           folder_path = CASE
             WHEN drive_folder_id = $2 THEN $4
             ELSE $4 || substring(folder_path FROM char_length($5) + 1)
           END,
           updated_at = NOW()
       WHERE account_name = $1
         AND is_deleted = FALSE
         AND (
           drive_folder_id = $2
           OR LEFT(folder_path, char_length($6)) = $6
         )
       RETURNING drive_folder_id, name, folder_path`,
      [
        target.account_name,
        target.drive_folder_id,
        newName,
        newPath,
        oldPath,
        oldPrefix,
      ]
    );

    await query(
      `UPDATE note_requests
       SET target_folder_path = $2,
           updated_at = NOW()
       WHERE target_folder_id = $1`,
      [target.drive_folder_id, newPath]
    );

    await recordAuditLog({
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: auth.user.role,
      action: "folder.rename",
      targetType: "folder",
      targetId: target.drive_folder_id,
      targetLabel: newPath,
      details: {
        oldPath,
        newPath,
        updatedSubfoldersCount: updatedRows.rows.length,
      },
      ipAddress: getRequestIp(request),
    });

    return NextResponse.json({
      ok: true,
      accountName: target.account_name,
      updatedFolders: updatedRows.rows,
      renamedFolder: {
        id: target.drive_folder_id,
        name: newName,
        oldPath,
        newPath,
      },
    });
  } catch (err) {
    console.error("[ADMIN FOLDER RENAME ERROR]", {
      folderId: target.drive_folder_id,
      err,
    });
    return NextResponse.json(
      { error: "Failed to rename folder in Google Drive" },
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
       AND is_deleted = FALSE
       AND ($2::text IS NULL OR account_name = $2)
     LIMIT 1`,
    [id, accountNameParam || null]
  );

  if (targetRes.rows.length === 0) {
    return NextResponse.json({ error: "Folder not found" }, { status: 404 });
  }

  const target = targetRes.rows[0];

  // Prevent accidental deletion of top-level root archive folders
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
      { error: "Top-level root folders cannot be deleted." },
      { status: 400 }
    );
  }

  try {
    // Recursively collect the target folder ID and all descendant subfolder IDs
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

    // Soft-delete folder subtree & nested resources in Supabase (preserving 30-day restore window)
    // and move target folder to Google Drive Trash in parallel.
    const [, dbResult] = await Promise.all([
      trashDriveFile({
        accountName: target.account_name,
        driveFileId: target.drive_folder_id,
      }),
      query<{
        deleted_resource_count: number;
        deleted_folder_count: number;
      }>(
        `WITH soft_deleted_resources AS (
           UPDATE resources
           SET is_deleted = TRUE,
               deleted_at = COALESCE(deleted_at, NOW()),
               deleted_by_user_id = COALESCE(deleted_by_user_id, $3),
               updated_at = NOW()
           WHERE account_name = $1
             AND parent_drive_id = ANY($2::text[])
             AND is_deleted = FALSE
           RETURNING id
         ),
         soft_deleted_folders AS (
           UPDATE drive_folders
           SET is_deleted = TRUE,
               deleted_at = COALESCE(deleted_at, NOW()),
               deleted_by_user_id = COALESCE(deleted_by_user_id, $3),
               updated_at = NOW()
           WHERE account_name = $1
             AND drive_folder_id = ANY($2::text[])
             AND is_deleted = FALSE
           RETURNING drive_folder_id
         )
         SELECT
           (SELECT COUNT(*)::int FROM soft_deleted_resources) AS deleted_resource_count,
           (SELECT COUNT(*)::int FROM soft_deleted_folders) AS deleted_folder_count`,
        [target.account_name, folderIds, auth.user.id]
      ),
    ]);

    const deletedResourcesCount = dbResult.rows[0]?.deleted_resource_count ?? 0;
    const deletedFoldersCount =
      dbResult.rows[0]?.deleted_folder_count ?? folderIds.length;

    await recordAuditLog({
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: auth.user.role,
      action: "folder.soft_delete",
      targetType: "folder",
      targetId: target.drive_folder_id,
      targetLabel: target.folder_path || target.name,
      details: {
        deletedResourcesCount,
        deletedFoldersCount,
      },
      ipAddress: getRequestIp(request),
    });

    return NextResponse.json({
      ok: true,
      softDeleted: true,
      deletedFolderId: target.drive_folder_id,
      deletedFolderIds: folderIds,
      deletedResourcesCount,
      deletedFoldersCount,
    });
  } catch (err) {
    console.error("[ADMIN FOLDER DELETE ERROR]", {
      folderId: target.drive_folder_id,
      err,
    });
    return NextResponse.json(
      { error: "Failed to move folder to Google Drive Trash" },
      { status: 502 }
    );
  }
}
