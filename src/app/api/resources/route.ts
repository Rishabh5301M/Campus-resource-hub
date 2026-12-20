import { NextRequest, NextResponse } from "next/server";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { enforceRateLimit } from "@/lib/rate-limit";
import { query } from "@/lib/db";
import { embedText } from "@/lib/embeddings";

export type SearchMode = "keyword" | "semantic" | "hybrid";

function parseSearchMode(raw: string | null): SearchMode {
  if (raw === "keyword" || raw === "semantic" || raw === "hybrid") {
    return raw;
  }
  return "hybrid";
}

async function logZeroResultQuery(params: {
  userId: string;
  queryText: string;
  searchMode: string;
  filters: Record<string, string | null>;
}) {
  const normalized = params.queryText.trim().toLowerCase();
  if (!normalized || normalized.length < 2) return;

  try {
    // Deduplicate identical zero-result queries from the same user within 1 hour
    await query(
      `INSERT INTO search_analytics (user_id, query_text, result_count, search_mode, filters)
       SELECT $1, $2, 0, $3, $4::jsonb
       WHERE NOT EXISTS (
         SELECT 1
         FROM search_analytics sa
         WHERE sa.user_id = $1
           AND LOWER(sa.query_text) = $2
           AND sa.result_count = 0
           AND sa.created_at >= NOW() - INTERVAL '1 hour'
       )`,
      [
        params.userId,
        normalized.slice(0, 200),
        params.searchMode,
        JSON.stringify(params.filters),
      ]
    );
  } catch (err) {
    console.warn("[SEARCH ANALYTICS] Failed to log zero-result query:", err);
  }
}

export async function GET(request: NextRequest) {
  const auth = await requireRole("viewer");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }
  const user = auth.user;

  const { searchParams } = new URL(request.url);
  const accountName = searchParams.get("account")?.trim() || null;
  const folderId = searchParams.get("folder")?.trim() || null;
  const q = searchParams.get("q")?.trim() || "";
  const requestedMode = parseSearchMode(searchParams.get("mode"));
  const semester = searchParams.get("semester")?.trim() || null;
  const subjectCode = searchParams.get("subjectCode")?.trim() || null;
  const resourceType = searchParams.get("resourceType")?.trim() || null;
  const examType = searchParams.get("examType")?.trim() || null;
  const academicYear = searchParams.get("academicYear")?.trim() || null;
  const limit = Math.min(Math.max(Number(searchParams.get("limit") || 50), 1), 100);

  if (q) {
    const rateLimited = enforceRateLimit(request, "search", user.id);
    if (rateLimited) {
      return rateLimited;
    }

    const queryEmbedding =
      requestedMode === "keyword"
        ? null
        : await embedText(q, { purpose: "query" });

    const effectiveMode: SearchMode =
      queryEmbedding && requestedMode !== "keyword" ? requestedMode : "keyword";

    if (queryEmbedding && effectiveMode === "semantic") {
      const sql = `
        WITH chunk_scores AS (
          SELECT
            resource_id,
            MAX(1 - (embedding <=> $11::vector)) AS best_chunk_sim,
            (ARRAY_AGG(content ORDER BY (embedding <=> $11::vector) ASC))[1] AS best_chunk_content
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
            CASE
              WHEN r.extracted_text <> '' AND r.search_vector @@ websearch_to_tsquery('english', $2) THEN
                ts_headline(
                  'english',
                  r.extracted_text,
                  websearch_to_tsquery('english', $2),
                  'StartSel=<mark>, StopSel=</mark>, MaxWords=26, MinWords=10, ShortWord=3, HighlightAll=FALSE'
                )
              WHEN cs.best_chunk_content IS NOT NULL THEN
                LEFT(cs.best_chunk_content, 200)
              ELSE NULL
            END AS snippet,
            GREATEST(
              COALESCE(1 - (r.file_embedding <=> $11::vector), 0),
              COALESCE(cs.best_chunk_sim, 0)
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
            AND ($6::text IS NULL OR r.semester = $6)
            AND ($7::text IS NULL OR r.subject_code = $7)
            AND ($8::text IS NULL OR r.resource_type = $8)
            AND ($9::text IS NULL OR r.exam_type = $9)
            AND ($10::text IS NULL OR r.academic_year = $10)
            AND (
              (r.file_embedding IS NOT NULL AND (1 - (r.file_embedding <=> $11::vector)) >= 0.30)
              OR cs.best_chunk_sim >= 0.30
            )
        )
        SELECT * FROM ranked
        ORDER BY relevance DESC, vote_score DESC, created_at DESC
        LIMIT $5
      `;
      const result = await query(sql, [
        user.id,
        q,
        accountName,
        folderId,
        limit,
        semester,
        subjectCode,
        resourceType,
        examType,
        academicYear,
        queryEmbedding,
      ]);

      if (result.rows.length === 0) {
        void logZeroResultQuery({
          userId: user.id,
          queryText: q,
          searchMode: effectiveMode,
          filters: { semester, subjectCode, resourceType, examType, academicYear },
        });
      }

      return NextResponse.json({
        resources: result.rows,
        mode: effectiveMode,
        requestedMode,
      });
    }

    if (queryEmbedding && effectiveMode === "hybrid") {
      const sql = `
        WITH chunk_scores AS (
          SELECT
            resource_id,
            MAX(1 - (embedding <=> $11::vector)) AS best_chunk_sim,
            (ARRAY_AGG(content ORDER BY (embedding <=> $11::vector) ASC))[1] AS best_chunk_content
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
            CASE
              WHEN r.extracted_text <> '' AND r.search_vector @@ websearch_to_tsquery('english', $2) THEN
                ts_headline(
                  'english',
                  r.extracted_text,
                  websearch_to_tsquery('english', $2),
                  'StartSel=<mark>, StopSel=</mark>, MaxWords=26, MinWords=10, ShortWord=3, HighlightAll=FALSE'
                )
              WHEN cs.best_chunk_content IS NOT NULL AND cs.best_chunk_sim >= 0.35 THEN
                LEFT(cs.best_chunk_content, 200)
              ELSE NULL
            END AS snippet,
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
                ),
                GREATEST(similarity(r.title, $2), similarity(r.file_name, $2))
              ) * 0.50 +
              GREATEST(
                COALESCE(1 - (r.file_embedding <=> $11::vector), 0),
                COALESCE(cs.best_chunk_sim, 0)
              ) * 0.50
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
            AND ($6::text IS NULL OR r.semester = $6)
            AND ($7::text IS NULL OR r.subject_code = $7)
            AND ($8::text IS NULL OR r.resource_type = $8)
            AND ($9::text IS NULL OR r.exam_type = $9)
            AND ($10::text IS NULL OR r.academic_year = $10)
            AND (
              r.search_vector @@ websearch_to_tsquery('english', $2)
              OR to_tsvector(
                'english',
                coalesce(r.title, '') || ' ' || coalesce(r.file_name, '') || ' ' || coalesce(df.folder_path, '')
              ) @@ websearch_to_tsquery('english', $2)
              OR r.title ILIKE '%' || $2 || '%'
              OR r.file_name ILIKE '%' || $2 || '%'
              OR df.folder_path ILIKE '%' || $2 || '%'
              OR similarity(r.title, $2) >= 0.25
              OR similarity(r.file_name, $2) >= 0.25
              OR (r.file_embedding IS NOT NULL AND (1 - (r.file_embedding <=> $11::vector)) >= 0.35)
              OR cs.best_chunk_sim >= 0.35
            )
        )
        SELECT * FROM ranked
        ORDER BY relevance DESC, vote_score DESC, created_at DESC
        LIMIT $5
      `;
      const result = await query(sql, [
        user.id,
        q,
        accountName,
        folderId,
        limit,
        semester,
        subjectCode,
        resourceType,
        examType,
        academicYear,
        queryEmbedding,
      ]);

      if (result.rows.length === 0) {
        void logZeroResultQuery({
          userId: user.id,
          queryText: q,
          searchMode: effectiveMode,
          filters: { semester, subjectCode, resourceType, examType, academicYear },
        });
      }

      return NextResponse.json({
        resources: result.rows,
        mode: effectiveMode,
        requestedMode,
      });
    }

    // Keyword + pg_trgm fallback (when mode=keyword OR GEMINI_API_KEY is unset)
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
        CASE
          WHEN r.extracted_text <> '' AND r.search_vector @@ websearch_to_tsquery('english', $2) THEN
            ts_headline(
              'english',
              r.extracted_text,
              websearch_to_tsquery('english', $2),
              'StartSel=<mark>, StopSel=</mark>, MaxWords=26, MinWords=10, ShortWord=3, HighlightAll=FALSE'
            )
          ELSE NULL
        END AS snippet,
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
          ),
          GREATEST(similarity(r.title, $2), similarity(r.file_name, $2))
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
        AND ($6::text IS NULL OR r.semester = $6)
        AND ($7::text IS NULL OR r.subject_code = $7)
        AND ($8::text IS NULL OR r.resource_type = $8)
        AND ($9::text IS NULL OR r.exam_type = $9)
        AND ($10::text IS NULL OR r.academic_year = $10)
        AND (
          r.search_vector @@ websearch_to_tsquery('english', $2)
          OR to_tsvector(
            'english',
            coalesce(r.title, '') || ' ' || coalesce(r.file_name, '') || ' ' || coalesce(df.folder_path, '')
          ) @@ websearch_to_tsquery('english', $2)
          OR r.title ILIKE '%' || $2 || '%'
          OR r.file_name ILIKE '%' || $2 || '%'
          OR df.folder_path ILIKE '%' || $2 || '%'
          OR similarity(r.title, $2) >= 0.25
          OR similarity(r.file_name, $2) >= 0.25
        )
      ORDER BY relevance DESC, vote_score DESC, r.created_at DESC
      LIMIT $5
    `;
    const result = await query(sql, [
      user.id,
      q,
      accountName,
      folderId,
      limit,
      semester,
      subjectCode,
      resourceType,
      examType,
      academicYear,
    ]);

    if (result.rows.length === 0) {
      void logZeroResultQuery({
        userId: user.id,
        queryText: q,
        searchMode: "keyword",
        filters: { semester, subjectCode, resourceType, examType, academicYear },
      });
    }

    return NextResponse.json({
      resources: result.rows,
      mode: "keyword",
      requestedMode,
    });
  }

  // Browse / filter mode (folder browsing, All Resources, or facet filter chips)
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
      AND ($5::text IS NULL OR r.semester = $5)
      AND ($6::text IS NULL OR r.subject_code = $6)
      AND ($7::text IS NULL OR r.resource_type = $7)
      AND ($8::text IS NULL OR r.exam_type = $8)
      AND ($9::text IS NULL OR r.academic_year = $9)
    ORDER BY COALESCE(r.drive_modified_at, r.created_at) DESC
    LIMIT $4
  `;

  const result = await query(sql, [
    user.id,
    accountName,
    folderId,
    limit,
    semester,
    subjectCode,
    resourceType,
    examType,
    academicYear,
  ]);
  return NextResponse.json({ resources: result.rows, mode: "browse" });
}
