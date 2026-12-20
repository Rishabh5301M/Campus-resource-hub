import path from "node:path";
import { getEnv } from "./env";

function normalizeAndCap(raw: string, maxChars: number): string {
  const cleaned = raw
    .replace(/\u0000/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return cleaned.slice(0, maxChars);
}

/**
 * Extracts text from supported document buffers and caps the output length
 * (default 12,000 chars) so the database stays comfortably under 500 MB.
 */
export async function extractTextFromBuffer(params: {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
}): Promise<string> {
  const { maxExtractedChars } = getEnv();
  const ext = path.extname(params.fileName).toLowerCase();
  const mime = params.mimeType.toLowerCase();

  try {
    if (mime === "application/pdf" || ext === ".pdf") {
      const pdfParse = (await import("pdf-parse")).default;
      const parsed = await pdfParse(params.buffer);
      return normalizeAndCap(parsed.text || "", maxExtractedChars);
    }

    if (
      mime ===
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
      ext === ".docx"
    ) {
      const mammoth = await import("mammoth");
      const result = await mammoth.extractRawText({ buffer: params.buffer });
      return normalizeAndCap(result.value || "", maxExtractedChars);
    }

    if (
      mime.startsWith("text/") ||
      ext === ".txt" ||
      ext === ".md" ||
      ext === ".csv"
    ) {
      return normalizeAndCap(params.buffer.toString("utf8"), maxExtractedChars);
    }
  } catch (err) {
    console.warn("[EXTRACT] Failed to extract text", {
      fileName: params.fileName,
      mimeType: params.mimeType,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return "";
}

/**
 * Splits extracted text into a small bounded number of chunks (default max 4)
 * for vector indexing without inflating database size.
 */
export function splitIntoBoundedChunks(text: string): string[] {
  const { maxChunksPerFile, chunkSizeChars } = getEnv();
  const trimmed = text.trim();
  if (!trimmed) return [];

  const chunks: string[] = [];
  let cursor = 0;
  const overlap = 150;

  while (cursor < trimmed.length && chunks.length < maxChunksPerFile) {
    const end = Math.min(cursor + chunkSizeChars, trimmed.length);
    const slice = trimmed.slice(cursor, end).trim();
    if (slice) {
      chunks.push(slice);
    }
    if (end >= trimmed.length) break;
    cursor = Math.max(end - overlap, cursor + 1);
  }

  return chunks;
}
