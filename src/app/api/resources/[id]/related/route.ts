import { NextRequest, NextResponse } from "next/server";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { query } from "@/lib/db";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("viewer");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }
  const user = auth.user;

  const { id } = await context.params;

  const targetRes = await query<{
    id: string;
    file_embedding_text: string | null;
    subject_code: string | null;
    semester: string | null;
    resource_type: string;
    tags: string[];
  }>(
    `SELECT
       id,
       file_embedding::text AS file_embedding_text,
       subject_code,
       semester,
       resource_type,
       tags
     FROM resources
     WHERE id = $1 AND is_deleted = FALSE
     LIMIT 1`,
    [id]
  );

  if (targetRes.rows.length === 0) {
    return NextResponse.json({ error: "Resource not found" }, { status: 404 });
  }

  const target = targetRes.rows[0];
  const tags = Array.isArray(target.tags) ? target.tags : [];

  if (target.file_embedding_text) {
    const relatedRes = await query(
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
         COALESCE(c_cnt.cnt, 0)::int AS comment_count,
         (
           CASE WHEN r.file_embedding IS NOT NULL
             THEN GREATEST(0, 1 - (r.file_embedding <=> $2::vector)) * 10
             ELSE 0
           END
           + CASE WHEN $3::text IS NOT NULL AND r.subject_code = $3 THEN 2.5 ELSE 0 END
           + CASE WHEN r.resource_type = $4 THEN 1.0 ELSE 0 END
           + CASE WHEN $5::text IS NOT NULL AND r.semester = $5 THEN 0.8 ELSE 0 END
           + COALESCE(
               (SELECT COUNT(*)::int FROM unnest(r.tags) AS t WHERE t = ANY($6::text[])),
               0
             ) * 0.6
         ) AS match_score
       FROM resources r
       LEFT JOIN drive_folders df
         ON df.account_name = r.account_name AND df.drive_folder_id = r.parent_drive_id
       LEFT JOIN users u ON u.id = r.uploaded_by_user_id
       LEFT JOIN (SELECT resource_id, SUM(value) AS score FROM votes GROUP BY resource_id) v_sum
         ON v_sum.resource_id = r.id
       LEFT JOIN votes uv ON uv.resource_id = r.id AND uv.user_id = $7
       LEFT JOIN (SELECT resource_id, COUNT(*) AS cnt FROM comments GROUP BY resource_id) c_cnt
         ON c_cnt.resource_id = r.id
       WHERE r.is_deleted = FALSE
         AND r.id <> $1
         AND (
           r.file_embedding IS NOT NULL
           OR ($3::text IS NOT NULL AND r.subject_code = $3)
           OR (cardinality($6::text[]) > 0 AND r.tags && $6::text[])
         )
       ORDER BY match_score DESC, vote_score DESC, r.created_at DESC
       LIMIT 6`,
      [
        id,
        target.file_embedding_text,
        target.subject_code,
        target.resource_type,
        target.semester,
        tags,
        user.id,
      ]
    );

    return NextResponse.json({
      related: relatedRes.rows,
      strategy: "pgvector",
    });
  }

  // Metadata fallback when embeddings are unavailable
  const fallbackRes = await query(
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
       COALESCE(c_cnt.cnt, 0)::int AS comment_count,
       (
         CASE WHEN $2::text IS NOT NULL AND r.subject_code = $2 THEN 5 ELSE 0 END
         + CASE WHEN $3::text <> 'other' AND r.resource_type = $3 THEN 2 ELSE 0 END
         + CASE WHEN $4::text IS NOT NULL AND r.semester = $4 THEN 1.5 ELSE 0 END
         + COALESCE(
             (SELECT COUNT(*)::int FROM unnest(r.tags) AS t WHERE t = ANY($5::text[])),
             0
           ) * 1.2
       ) AS match_score
     FROM resources r
     LEFT JOIN drive_folders df
       ON df.account_name = r.account_name AND df.drive_folder_id = r.parent_drive_id
     LEFT JOIN users u ON u.id = r.uploaded_by_user_id
     LEFT JOIN (SELECT resource_id, SUM(value) AS score FROM votes GROUP BY resource_id) v_sum
       ON v_sum.resource_id = r.id
     LEFT JOIN votes uv ON uv.resource_id = r.id AND uv.user_id = $6
     LEFT JOIN (SELECT resource_id, COUNT(*) AS cnt FROM comments GROUP BY resource_id) c_cnt
       ON c_cnt.resource_id = r.id
     WHERE r.is_deleted = FALSE
       AND r.id <> $1
       AND (
         ($2::text IS NOT NULL AND r.subject_code = $2)
         OR (cardinality($5::text[]) > 0 AND r.tags && $5::text[])
         OR ($3::text <> 'other' AND r.resource_type = $3 AND $4::text IS NOT NULL AND r.semester = $4)
       )
     ORDER BY match_score DESC, vote_score DESC, r.created_at DESC
     LIMIT 6`,
    [id, target.subject_code, target.resource_type, target.semester, tags, user.id]
  );

  return NextResponse.json({
    related: fallbackRes.rows,
    strategy: "metadata",
  });
}
