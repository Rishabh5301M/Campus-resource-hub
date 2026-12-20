import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminUser } from "@/lib/auth";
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
  const auth = await requireAdminUser();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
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
  const auth = await requireAdminUser();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  const accountNameParam = new URL(request.url).searchParams
    .get("accountName")
    ?.trim();

  const targetRes = await query<{
    account_name: string;
    drive_folder_id: string;
    name: string;
    parent_drive_id: string | null;
    root_folder_id: string;
  }>(
    `SELECT account_name, drive_folder_id, name, parent_drive_id, root_folder_id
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

    // Run Google Drive folder trashing (trashes all nested contents in Drive)
    // and Supabase deletion (resource_chunks, votes, comments, resources, drive_folders) in parallel.
    const [, dbResult] = await Promise.all([
      trashDriveFile({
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

    return NextResponse.json({
      ok: true,
      deletedFolderId: target.drive_folder_id,
      deletedFolderIds: folderIds,
      deletedResourcesCount: dbResult.rows[0]?.deleted_resource_count ?? 0,
      deletedFoldersCount: dbResult.rows[0]?.deleted_folder_count ?? folderIds.length,
    });
  } catch (err) {
    console.error("[ADMIN FOLDER DELETE ERROR]", {
      folderId: target.drive_folder_id,
      err,
    });
    return NextResponse.json(
      { error: "Failed to delete folder from Google Drive" },
      { status: 502 }
    );
  }
}
