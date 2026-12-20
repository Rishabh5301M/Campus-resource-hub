import { NextResponse } from "next/server";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { query } from "@/lib/db";

export const dynamic = "force-dynamic";

const RESTORE_WINDOW_DAYS = 30;

function computeRestoreWindow(deletedAt: string | null): {
  daysRemaining: number;
  isExpired: boolean;
} {
  if (!deletedAt) {
    return { daysRemaining: RESTORE_WINDOW_DAYS, isExpired: false };
  }
  const ageDays =
    (Date.now() - new Date(deletedAt).getTime()) / (1000 * 60 * 60 * 24);
  const daysRemaining = Math.max(
    0,
    Math.ceil(RESTORE_WINDOW_DAYS - ageDays)
  );
  return {
    daysRemaining,
    isExpired: ageDays > RESTORE_WINDOW_DAYS,
  };
}

export async function GET() {
  const auth = await requireRole("moderator");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const [deletedFilesRes, deletedFoldersRes] = await Promise.all([
    query<{
      id: string;
      account_name: string;
      parent_drive_id: string;
      title: string;
      file_name: string;
      mime_type: string;
      size_bytes: number;
      folder_path: string | null;
      uploader_email: string | null;
      deleted_by_email: string | null;
      deleted_at: string | null;
    }>(
      `SELECT
         r.id,
         r.account_name,
         r.parent_drive_id,
         r.title,
         r.file_name,
         r.mime_type,
         r.size_bytes,
         df.folder_path,
         u_up.email AS uploader_email,
         u_del.email AS deleted_by_email,
         COALESCE(r.deleted_at, r.updated_at) AS deleted_at
       FROM resources r
       LEFT JOIN drive_folders df
         ON df.account_name = r.account_name AND df.drive_folder_id = r.parent_drive_id
       LEFT JOIN users u_up ON u_up.id = r.uploaded_by_user_id
       LEFT JOIN users u_del ON u_del.id = r.deleted_by_user_id
       WHERE r.is_deleted = TRUE
       ORDER BY COALESCE(r.deleted_at, r.updated_at) DESC
       LIMIT 500`
    ),
    query<{
      id: string;
      account_name: string;
      drive_folder_id: string;
      name: string;
      parent_drive_id: string | null;
      root_folder_id: string;
      folder_path: string;
      deleted_by_email: string | null;
      deleted_at: string | null;
      nested_files_count: number;
    }>(
      `SELECT
         df.id,
         df.account_name,
         df.drive_folder_id,
         df.name,
         df.parent_drive_id,
         df.root_folder_id,
         df.folder_path,
         u_del.email AS deleted_by_email,
         COALESCE(df.deleted_at, df.updated_at) AS deleted_at,
         COALESCE(rc.cnt, 0)::int AS nested_files_count
       FROM drive_folders df
       LEFT JOIN users u_del ON u_del.id = df.deleted_by_user_id
       LEFT JOIN (
         SELECT account_name, parent_drive_id, COUNT(*) AS cnt
         FROM resources
         WHERE is_deleted = TRUE
         GROUP BY account_name, parent_drive_id
       ) rc ON rc.account_name = df.account_name AND rc.parent_drive_id = df.drive_folder_id
       WHERE df.is_deleted = TRUE
       ORDER BY COALESCE(df.deleted_at, df.updated_at) DESC
       LIMIT 300`
    ),
  ]);

  return NextResponse.json({
    restoreWindowDays: RESTORE_WINDOW_DAYS,
    resources: deletedFilesRes.rows.map((row) => ({
      ...row,
      ...computeRestoreWindow(row.deleted_at),
    })),
    folders: deletedFoldersRes.rows.map((row) => ({
      ...row,
      ...computeRestoreWindow(row.deleted_at),
    })),
  });
}
