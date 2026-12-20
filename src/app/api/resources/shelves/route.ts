import { NextResponse } from "next/server";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { query } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireRole("viewer");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }
  const user = auth.user;

  const [trendingRes, recentRes, facetsRes] = await Promise.all([
    query(
      `WITH recent_votes AS (
         SELECT resource_id, COALESCE(SUM(value), 0)::int AS recent_score
         FROM votes
         WHERE updated_at >= NOW() - INTERVAL '7 days'
         GROUP BY resource_id
       ),
       all_votes AS (
         SELECT resource_id, COALESCE(SUM(value), 0)::int AS score
         FROM votes
         GROUP BY resource_id
       ),
       c_cnt AS (
         SELECT resource_id, COUNT(*)::int AS cnt
         FROM comments
         GROUP BY resource_id
       )
       SELECT
         r.id,
         r.account_name,
         r.drive_file_id,
         r.root_folder_id,
         r.parent_drive_id,
         r.title,
         r.file_name,
         r.mime_type,
         r.size_bytes,
         r.web_view_link,
         r.drive_modified_at,
         r.created_at,
         r.subject_code,
         r.semester,
         r.resource_type,
         r.exam_type,
         r.academic_year,
         r.tags,
         r.download_count,
         df.folder_path,
         u.email AS uploaded_by_email,
         COALESCE(av.score, 0)::int AS vote_score,
         COALESCE(uv.value, 0)::int AS user_vote,
         COALESCE(cc.cnt, 0)::int AS comment_count,
         (COALESCE(rv.recent_score, 0) * 3 + r.download_count + COALESCE(av.score, 0)) AS trending_score
       FROM resources r
       LEFT JOIN drive_folders df
         ON df.account_name = r.account_name AND df.drive_folder_id = r.parent_drive_id
       LEFT JOIN users u ON u.id = r.uploaded_by_user_id
       LEFT JOIN recent_votes rv ON rv.resource_id = r.id
       LEFT JOIN all_votes av ON av.resource_id = r.id
       LEFT JOIN votes uv ON uv.resource_id = r.id AND uv.user_id = $1
       LEFT JOIN c_cnt cc ON cc.resource_id = r.id
       WHERE r.is_deleted = FALSE
       ORDER BY trending_score DESC, r.created_at DESC
       LIMIT 6`,
      [user.id]
    ),
    query(
      `SELECT
         r.id,
         r.account_name,
         r.drive_file_id,
         r.root_folder_id,
         r.parent_drive_id,
         r.title,
         r.file_name,
         r.mime_type,
         r.size_bytes,
         r.web_view_link,
         r.drive_modified_at,
         r.created_at,
         r.subject_code,
         r.semester,
         r.resource_type,
         r.exam_type,
         r.academic_year,
         r.tags,
         r.download_count,
         df.folder_path,
         u.email AS uploaded_by_email,
         COALESCE(v_sum.score, 0)::int AS vote_score,
         COALESCE(uv.value, 0)::int AS user_vote,
         COALESCE(c_cnt.cnt, 0)::int AS comment_count
       FROM resources r
       LEFT JOIN drive_folders df
         ON df.account_name = r.account_name AND df.drive_folder_id = r.parent_drive_id
       LEFT JOIN users u ON u.id = r.uploaded_by_user_id
       LEFT JOIN (SELECT resource_id, SUM(value) AS score FROM votes GROUP BY resource_id) v_sum
         ON v_sum.resource_id = r.id
       LEFT JOIN votes uv ON uv.resource_id = r.id AND uv.user_id = $1
       LEFT JOIN (SELECT resource_id, COUNT(*) AS cnt FROM comments GROUP BY resource_id) c_cnt
         ON c_cnt.resource_id = r.id
       WHERE r.is_deleted = FALSE
       ORDER BY r.created_at DESC
       LIMIT 6`,
      [user.id]
    ),
    query<{
      semesters: string[] | null;
      subject_codes: string[] | null;
      resource_types: string[] | null;
      exam_types: string[] | null;
      academic_years: string[] | null;
    }>(
      `SELECT
         ARRAY(
           SELECT DISTINCT semester FROM resources
           WHERE is_deleted = FALSE AND semester IS NOT NULL AND semester <> ''
           ORDER BY semester ASC
         ) AS semesters,
         ARRAY(
           SELECT DISTINCT subject_code FROM resources
           WHERE is_deleted = FALSE AND subject_code IS NOT NULL AND subject_code <> ''
           ORDER BY subject_code ASC
           LIMIT 40
         ) AS subject_codes,
         ARRAY(
           SELECT DISTINCT resource_type FROM resources
           WHERE is_deleted = FALSE AND resource_type IS NOT NULL AND resource_type <> 'other'
           ORDER BY resource_type ASC
         ) AS resource_types,
         ARRAY(
           SELECT DISTINCT exam_type FROM resources
           WHERE is_deleted = FALSE AND exam_type IS NOT NULL AND exam_type <> ''
           ORDER BY exam_type ASC
         ) AS exam_types,
         ARRAY(
           SELECT DISTINCT academic_year FROM resources
           WHERE is_deleted = FALSE AND academic_year IS NOT NULL AND academic_year <> ''
           ORDER BY academic_year DESC
         ) AS academic_years`
    ),
  ]);

  const f = facetsRes.rows[0];
  return NextResponse.json({
    trendingThisWeek: trendingRes.rows,
    recentlyAdded: recentRes.rows,
    facets: {
      semesters: f?.semesters || [],
      subjectCodes: f?.subject_codes || [],
      resourceTypes: f?.resource_types || [],
      examTypes: f?.exam_types || [],
      academicYears: f?.academic_years || [],
    },
  });
}
