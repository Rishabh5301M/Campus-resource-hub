import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { embedText } from "@/lib/embeddings";

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const accountName = searchParams.get("account")?.trim() || null;
  const folderId = searchParams.get("folder")?.trim() || null;
  const q = searchParams.get("q")?.trim() || "";
  const limit = Math.min(Math.max(Number(searchParams.get("limit") || 50), 1), 100);

  if (q) {
    const queryEmbedding = await embedText(q);
    const params: unknown[] = [user.id, q, accountName, folderId, limit];

    if (queryEmbedding) {
      params.push(queryEmbedding);
      const sql = `
        WITH chunk_scores AS (
          SELECT resource_id, MAX(1 - (embedding <=> $6::vector)) AS best_chunk_sim
          FROM resource_chunks
          WHERE embedding IS NOT NULL
          GROUP BY resource_id
        ),
        ranked AS (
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
            df.folder_path,
            u.email AS uploaded_by_email,
            COALESCE(v_sum.score, 0)::int AS vote_score,
            COALESCE(uv.value, 0)::int AS user_vote,
            COALESCE(c_cnt.cnt, 0)::int AS comment_count,
            (
              GREATEST(
                COALESCE(ts_rank(r.search_vector, websearch_to_tsquery('english', $2)), 0),
                COALESCE(
                  ts_rank(
                    to_tsvector(
                      'english',
                      coalesce(r.title, '') || ' ' || coalesce(r.file_name, '') || ' ' || coalesce(df.folder_path, '')
                    ),
                    websearch_to_tsquery('english', $2)
                  ),
                  0
                )
              ) * 0.55 +
              GREATEST(
                COALESCE(1 - (r.file_embedding <=> $6::vector), 0),
                COALESCE(cs.best_chunk_sim, 0)
              ) * 0.45
            ) AS relevance
          FROM resources r
          LEFT JOIN drive_folders df
            ON df.account_name = r.account_name AND df.drive_folder_id = r.parent_drive_id
          LEFT JOIN users u ON u.id = r.uploaded_by_user_id
          LEFT JOIN chunk_scores cs ON cs.resource_id = r.id
          LEFT JOIN (
            SELECT resource_id, SUM(value) AS score FROM votes GROUP BY resource_id
          ) v_sum ON v_sum.resource_id = r.id
          LEFT JOIN votes uv ON uv.resource_id = r.id AND uv.user_id = $1
          LEFT JOIN (
            SELECT resource_id, COUNT(*) AS cnt FROM comments GROUP BY resource_id
          ) c_cnt ON c_cnt.resource_id = r.id
          WHERE r.is_deleted = FALSE
            AND ($3::text IS NULL OR r.account_name = $3)
            AND ($4::text IS NULL OR r.parent_drive_id = $4 OR r.root_folder_id = $4)
            AND (
              r.search_vector @@ websearch_to_tsquery('english', $2)
              OR to_tsvector(
                'english',
                coalesce(r.title, '') || ' ' || coalesce(r.file_name, '') || ' ' || coalesce(df.folder_path, '')
              ) @@ websearch_to_tsquery('english', $2)
              OR r.title ILIKE '%' || $2 || '%'
              OR r.file_name ILIKE '%' || $2 || '%'
              OR df.folder_path ILIKE '%' || $2 || '%'
              OR (r.file_embedding IS NOT NULL AND (1 - (r.file_embedding <=> $6::vector)) >= 0.35)
              OR cs.best_chunk_sim >= 0.35
            )
        )
        SELECT * FROM ranked
        ORDER BY relevance DESC, vote_score DESC, created_at DESC
        LIMIT $5
      `;
      const result = await query(sql, params);
      return NextResponse.json({ resources: result.rows, mode: "hybrid" });
    }

    // Full-text fallback when GEMINI_API_KEY is not configured
    const sql = `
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
        df.folder_path,
        u.email AS uploaded_by_email,
        COALESCE(v_sum.score, 0)::int AS vote_score,
        COALESCE(uv.value, 0)::int AS user_vote,
        COALESCE(c_cnt.cnt, 0)::int AS comment_count,
        GREATEST(
          COALESCE(ts_rank(r.search_vector, websearch_to_tsquery('english', $2)), 0),
          COALESCE(
            ts_rank(
              to_tsvector(
                'english',
                coalesce(r.title, '') || ' ' || coalesce(r.file_name, '') || ' ' || coalesce(df.folder_path, '')
              ),
              websearch_to_tsquery('english', $2)
            ),
            0
          )
        ) AS relevance
      FROM resources r
      LEFT JOIN drive_folders df
        ON df.account_name = r.account_name AND df.drive_folder_id = r.parent_drive_id
      LEFT JOIN users u ON u.id = r.uploaded_by_user_id
      LEFT JOIN (
        SELECT resource_id, SUM(value) AS score FROM votes GROUP BY resource_id
      ) v_sum ON v_sum.resource_id = r.id
      LEFT JOIN votes uv ON uv.resource_id = r.id AND uv.user_id = $1
      LEFT JOIN (
        SELECT resource_id, COUNT(*) AS cnt FROM comments GROUP BY resource_id
      ) c_cnt ON c_cnt.resource_id = r.id
      WHERE r.is_deleted = FALSE
        AND ($3::text IS NULL OR r.account_name = $3)
        AND ($4::text IS NULL OR r.parent_drive_id = $4 OR r.root_folder_id = $4)
        AND (
          r.search_vector @@ websearch_to_tsquery('english', $2)
          OR to_tsvector(
            'english',
            coalesce(r.title, '') || ' ' || coalesce(r.file_name, '') || ' ' || coalesce(df.folder_path, '')
          ) @@ websearch_to_tsquery('english', $2)
          OR r.title ILIKE '%' || $2 || '%'
          OR r.file_name ILIKE '%' || $2 || '%'
          OR df.folder_path ILIKE '%' || $2 || '%'
        )
      ORDER BY relevance DESC, vote_score DESC, r.created_at DESC
      LIMIT $5
    `;
    const result = await query(sql, params);
    return NextResponse.json({ resources: result.rows, mode: "fulltext" });
  }

  const sql = `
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
      df.folder_path,
      u.email AS uploaded_by_email,
      COALESCE(v_sum.score, 0)::int AS vote_score,
      COALESCE(uv.value, 0)::int AS user_vote,
      COALESCE(c_cnt.cnt, 0)::int AS comment_count
    FROM resources r
    LEFT JOIN drive_folders df
      ON df.account_name = r.account_name AND df.drive_folder_id = r.parent_drive_id
    LEFT JOIN users u ON u.id = r.uploaded_by_user_id
    LEFT JOIN (
      SELECT resource_id, SUM(value) AS score FROM votes GROUP BY resource_id
    ) v_sum ON v_sum.resource_id = r.id
    LEFT JOIN votes uv ON uv.resource_id = r.id AND uv.user_id = $1
    LEFT JOIN (
      SELECT resource_id, COUNT(*) AS cnt FROM comments GROUP BY resource_id
    ) c_cnt ON c_cnt.resource_id = r.id
    WHERE r.is_deleted = FALSE
      AND ($2::text IS NULL OR r.account_name = $2)
      AND ($3::text IS NULL OR r.parent_drive_id = $3 OR r.root_folder_id = $3)
    ORDER BY COALESCE(r.drive_modified_at, r.created_at) DESC
    LIMIT $4
  `;

  const result = await query(sql, [user.id, accountName, folderId, limit]);
  return NextResponse.json({ resources: result.rows, mode: "browse" });
}
