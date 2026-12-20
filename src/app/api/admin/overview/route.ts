import { NextResponse } from "next/server";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { query } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireRole("moderator");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const [allUploadsRes, commentsRes, trashCountsRes] = await Promise.all([
    query(
      `SELECT
         r.id,
         r.account_name,
         r.parent_drive_id,
         r.title,
         r.file_name,
         r.mime_type,
         r.size_bytes,
         r.drive_modified_at,
         r.created_at,
         df.folder_path,
         u.email AS uploader_email,
         COALESCE(v_agg.upvotes, 0)::int AS upvotes,
         COALESCE(v_agg.downvotes, 0)::int AS downvotes,
         COALESCE(v_agg.score, 0)::int AS vote_score,
         COALESCE(c_agg.cnt, 0)::int AS comment_count
       FROM resources r
       LEFT JOIN drive_folders df
         ON df.account_name = r.account_name AND df.drive_folder_id = r.parent_drive_id
       LEFT JOIN users u ON u.id = r.uploaded_by_user_id
       LEFT JOIN (
         SELECT
           resource_id,
           COUNT(*) FILTER (WHERE value = 1) AS upvotes,
           COUNT(*) FILTER (WHERE value = -1) AS downvotes,
           SUM(value) AS score
         FROM votes
         GROUP BY resource_id
       ) v_agg ON v_agg.resource_id = r.id
       LEFT JOIN (
         SELECT resource_id, COUNT(*) AS cnt
         FROM comments
         GROUP BY resource_id
       ) c_agg ON c_agg.resource_id = r.id
       WHERE r.is_deleted = FALSE
       ORDER BY r.created_at DESC
       LIMIT 5000`
    ),
    query(
      `SELECT
         c.id,
         c.body,
         c.created_at,
         u.email AS commenter_email,
         r.id AS resource_id,
         r.title AS resource_title,
         r.file_name
       FROM comments c
       JOIN users u ON u.id = c.user_id
       JOIN resources r ON r.id = c.resource_id
       WHERE r.is_deleted = FALSE
       ORDER BY c.created_at DESC
       LIMIT 100`
    ),
    query<{ trash_resources: number; trash_folders: number }>(
      `SELECT
         (SELECT COUNT(*)::int FROM resources WHERE is_deleted = TRUE) AS trash_resources,
         (SELECT COUNT(*)::int FROM drive_folders WHERE is_deleted = TRUE) AS trash_folders`
    ),
  ]);

  const allUploads = allUploadsRes.rows;
  const recentUploads = allUploads.slice(0, 50);
  const trashResources = trashCountsRes.rows[0]?.trash_resources ?? 0;
  const trashFolders = trashCountsRes.rows[0]?.trash_folders ?? 0;

  return NextResponse.json({
    recentUploads,
    allUploads,
    commentsFeed: commentsRes.rows,
    trashCount: trashResources + trashFolders,
  });
}
