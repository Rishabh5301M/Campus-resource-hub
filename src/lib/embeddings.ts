import { GoogleGenAI } from "@google/genai";
import { getEnv } from "./env";
import { splitIntoBoundedChunks } from "./extract";

function normalizeVector(values: number[]): number[] {
  let sumSq = 0;
  for (const v of values) {
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (!norm || !Number.isFinite(norm)) return values;
  return values.map((v) => v / norm);
}

function toPgVectorLiteral(values: number[] | undefined | null): string | null {
  if (!values || values.length === 0) return null;
  return `[${values.map((v) => Number(v.toFixed(6))).join(",")}]`;
}

export interface EmbedOptions {
  purpose?: "query" | "document";
  title?: string;
}

/**
 * Embeds text using Gemini (`gemini-embedding-2` by default, or `gemini-embedding-001`
 * when explicitly configured via `GEMINI_EMBEDDING_MODEL`).
 * - Never sends `taskType` in config (`gemini-embedding-2` encodes task in prompt text).
 * - Requests `outputDimensionality` (768 by default).
 * - Manually L2-normalizes truncated vectors when using `gemini-embedding-001` (< 3072 dims).
 */
export async function embedText(
  text: string,
  options: EmbedOptions = {}
): Promise<string | null> {
  const env = getEnv();
  const trimmed = text.trim();
  if (!env.geminiApiKey || !trimmed) {
    return null;
  }

  const model =
    env.geminiEmbeddingModel === "gemini-embedding-001"
      ? "gemini-embedding-001"
      : "gemini-embedding-2";

  const purpose = options.purpose || "query";
  const promptText =
    purpose === "query"
      ? `task: search result | query: ${trimmed.slice(0, 4000)}`
      : `title: ${(options.title || "none").slice(0, 200)} | text: ${trimmed.slice(0, 7500)}`;

  try {
    const ai = new GoogleGenAI({ apiKey: env.geminiApiKey });
    const response = await ai.models.embedContent({
      model,
      contents: promptText,
      config: {
        outputDimensionality: env.embeddingDimensions,
      },
    });
    let values = response.embeddings?.[0]?.values;
    if (!values || values.length === 0) {
      return null;
    }
    if (model === "gemini-embedding-001" && values.length < 3072) {
      values = normalizeVector(values);
    }
    return toPgVectorLiteral(values);
  } catch (err) {
    console.warn("[EMBEDDINGS] Gemini embedding failed, falling back cleanly", {
      model,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Generates 1 file-level embedding + up to MAX_CHUNKS_PER_FILE (default 12)
 * chunk embeddings so pgvector storage stays compact (< 500 MB free tier).
 */
export async function generateFileAndChunkEmbeddings(params: {
  title: string;
  fileName: string;
  folderPath?: string | null;
  extractedText: string;
}): Promise<{
  fileEmbeddingLiteral: string | null;
  chunks: Array<{
    index: number;
    content: string;
    embeddingLiteral: string | null;
  }>;
}> {
  const summaryInput = [
    `Title: ${params.title}`,
    `Filename: ${params.fileName}`,
    params.folderPath ? `Folder: ${params.folderPath}` : "",
    params.extractedText ? params.extractedText.slice(0, 4000) : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const fileEmbeddingLiteral = await embedText(summaryInput, {
    purpose: "document",
    title: params.title,
  });

  const rawChunks = splitIntoBoundedChunks(params.extractedText);

  const chunks: Array<{
    index: number;
    content: string;
    embeddingLiteral: string | null;
  }> = [];

  for (let i = 0; i < rawChunks.length; i++) {
    const content = rawChunks[i];
    const embeddingLiteral = await embedText(content, {
      purpose: "document",
      title: `${params.title} (part ${i + 1})`,
    });
    chunks.push({
      index: i,
      content,
      embeddingLiteral,
    });
  }

  return { fileEmbeddingLiteral, chunks };
}
