import { getPool, query } from "./db";
import { downloadDriveFileBuffer } from "./drive";
import { generateFileAndChunkEmbeddings } from "./embeddings";
import { getEnv } from "./env";
import { extractTextFromBuffer } from "./extract";
import { computeTextSimHash } from "./simhash";

const INDEXABLE_PREDICATE = `(
  r.mime_type = 'application/pdf'
  OR r.mime_type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  OR r.mime_type LIKE 'text/%'
  OR LOWER(r.file_name) LIKE '%.pdf'
  OR LOWER(r.file_name) LIKE '%.docx'
  OR LOWER(r.file_name) LIKE '%.txt'
  OR LOWER(r.file_name) LIKE '%.md'
  OR LOWER(r.file_name) LIKE '%.csv'
)`;

export interface IndexingProgressStats {
  totalIndexable: number;
  indexedCount: number;
  pendingCount: number;
  embeddedCount: number;
  chunksCount: number;
  geminiConfigured: boolean;
  embeddingModel: string;
}

export interface IndexBatchItemLog {
  id: string;
  fileName: string;
  status: "indexed" | "empty_text" | "failed";
  extractedChars: number;
  chunksStored: number;
  hasFileEmbedding: boolean;
  error?: string;
}

export interface IndexBatchResult {
  skipped: boolean;
  processed: number;
  succeeded: number;
  emptyText: number;
  failed: number;
  remainingCount: number;
  items: IndexBatchItemLog[];
}

declare global {
  // eslint-disable-next-line no-var
  var __resourceHubIndexerRunning: boolean | undefined;
}

export async function getIndexingProgress(): Promise<IndexingProgressStats> {
  const env = getEnv();
  const res = await query<{
    total_indexable: number;
    indexed_count: number;
    pending_count: number;
    embedded_count: number;
    chunks_count: number;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE ${INDEXABLE_PREDICATE})::int AS total_indexable,
       COUNT(*) FILTER (
         WHERE ${INDEXABLE_PREDICATE}
           AND r.indexed_at IS NOT NULL
           AND (r.drive_modified_at IS NULL OR r.indexed_at >= r.drive_modified_at)
       )::int AS indexed_count,
       COUNT(*) FILTER (
         WHERE ${INDEXABLE_PREDICATE}
           AND (r.indexed_at IS NULL OR (r.drive_modified_at IS NOT NULL AND r.indexed_at < r.drive_modified_at))
       )::int AS pending_count,
       COUNT(*) FILTER (WHERE r.file_embedding IS NOT NULL)::int AS embedded_count,
       (SELECT COUNT(*)::int FROM resource_chunks) AS chunks_count
     FROM resources r
     WHERE r.is_deleted = FALSE`
  );

  const row = res.rows[0];
  return {
    totalIndexable: row?.total_indexable ?? 0,
    indexedCount: row?.indexed_count ?? 0,
    pendingCount: row?.pending_count ?? 0,
    embeddedCount: row?.embedded_count ?? 0,
    chunksCount: row?.chunks_count ?? 0,
    geminiConfigured: Boolean(env.geminiApiKey),
    embeddingModel:
      env.geminiEmbeddingModel === "gemini-embedding-001"
        ? "gemini-embedding-001"
        : "gemini-embedding-2",
  };
}

/**
 * Sequentially downloads a small batch of unindexed PDF/DOCX/text resources
 * from Drive, extracts capped text (max 25,000 chars), computes 64-bit SimHash,
 * updates `resources.extracted_text` (and `search_vector`), and generates
 * `gemini-embedding-2` file + up to 12 chunk embeddings when GEMINI_API_KEY is set.
 */
export async function runContentIndexBatch(params?: {
  limit?: number;
  onItemProcessed?: (log: IndexBatchItemLog, index: number, total: number) => void;
}): Promise<IndexBatchResult> {
  if (globalThis.__resourceHubIndexerRunning) {
    const progress = await getIndexingProgress();
    return {
      skipped: true,
      processed: 0,
      succeeded: 0,
      emptyText: 0,
      failed: 0,
      remainingCount: progress.pendingCount,
      items: [],
    };
  }

  globalThis.__resourceHubIndexerRunning = true;
  const limit = Math.min(Math.max(params?.limit ?? 10, 1), 50);

  try {
    const candidatesRes = await query<{
      id: string;
      account_name: string;
      drive_file_id: string;
      title: string;
      file_name: string;
      mime_type: string;
      size_bytes: number;
      folder_path: string | null;
    }>(
      `SELECT
         r.id,
         r.account_name,
         r.drive_file_id,
         r.title,
         r.file_name,
         r.mime_type,
         r.size_bytes,
         df.folder_path
       FROM resources r
       LEFT JOIN drive_folders df
         ON df.account_name = r.account_name AND df.drive_folder_id = r.parent_drive_id
       WHERE r.is_deleted = FALSE
         AND ${INDEXABLE_PREDICATE}
         AND (
           r.indexed_at IS NULL
           OR (r.drive_modified_at IS NOT NULL AND r.indexed_at < r.drive_modified_at)
         )
       ORDER BY COALESCE(r.drive_modified_at, r.created_at) DESC
       LIMIT $1`,
      [limit]
    );

    const candidates = candidatesRes.rows;
    const items: IndexBatchItemLog[] = [];
    let succeeded = 0;
    let emptyText = 0;
    let failed = 0;
    const pool = getPool();

    for (let i = 0; i < candidates.length; i++) {
      const row = candidates[i];
      try {
        const buffer = await downloadDriveFileBuffer({
          accountName: row.account_name,
          driveFileId: row.drive_file_id,
        });

        const extractedText = await extractTextFromBuffer({
          buffer,
          mimeType: row.mime_type,
          fileName: row.file_name,
        });

        const simhash = extractedText ? computeTextSimHash(extractedText) : null;
        const { fileEmbeddingLiteral, chunks } =
          await generateFileAndChunkEmbeddings({
            title: row.title,
            fileName: row.file_name,
            folderPath: row.folder_path,
            extractedText,
          });

        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query(
            `UPDATE resources
             SET extracted_text = $2,
                 content_simhash = $3,
                 file_embedding = COALESCE($4::vector, file_embedding),
                 indexed_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1`,
            [row.id, extractedText, simhash, fileEmbeddingLiteral]
          );

          await client.query(
            `DELETE FROM resource_chunks WHERE resource_id = $1`,
            [row.id]
          );

          for (const chunk of chunks) {
            await client.query(
              `INSERT INTO resource_chunks (resource_id, chunk_index, content, embedding)
               VALUES ($1, $2, $3, $4::vector)`,
              [row.id, chunk.index, chunk.content, chunk.embeddingLiteral]
            );
          }

          await client.query("COMMIT");
        } catch (txErr) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw txErr;
        } finally {
          client.release();
        }

        const log: IndexBatchItemLog = {
          id: row.id,
          fileName: row.file_name,
          status: extractedText ? "indexed" : "empty_text",
          extractedChars: extractedText.length,
          chunksStored: chunks.length,
          hasFileEmbedding: Boolean(fileEmbeddingLiteral),
        };
        items.push(log);
        if (extractedText) {
          succeeded++;
        } else {
          emptyText++;
        }
        params?.onItemProcessed?.(log, i + 1, candidates.length);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const log: IndexBatchItemLog = {
          id: row.id,
          fileName: row.file_name,
          status: "failed",
          extractedChars: 0,
          chunksStored: 0,
          hasFileEmbedding: false,
          error: message,
        };
        items.push(log);
        failed++;
        params?.onItemProcessed?.(log, i + 1, candidates.length);
      }
    }

    const after = await getIndexingProgress();
    return {
      skipped: false,
      processed: candidates.length,
      succeeded,
      emptyText,
      failed,
      remainingCount: after.pendingCount,
      items,
    };
  } finally {
    globalThis.__resourceHubIndexerRunning = false;
  }
}
