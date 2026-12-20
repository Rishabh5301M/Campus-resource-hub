import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminUser } from "@/lib/auth";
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
  const auth = await requireAdminUser();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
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
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdminUser();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  const existingRes = await query<{
    id: string;
    account_name: string;
    drive_file_id: string;
  }>(
    `SELECT id, account_name, drive_file_id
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
    // Run Google Drive trash and Supabase deletion (cascading resource_chunks,
    // votes, and comments) in parallel for minimal latency.
    await Promise.all([
      trashDriveFile({
        accountName: existing.account_name,
        driveFileId: existing.drive_file_id,
      }),
      query(`DELETE FROM resources WHERE id = $1`, [id]),
    ]);

    return NextResponse.json({ ok: true, id });
  } catch (err) {
    console.error("[ADMIN DELETE ERROR]", { resourceId: id, err });
    return NextResponse.json(
      { error: "Failed to delete file from Google Drive" },
      { status: 502 }
    );
  }
}
