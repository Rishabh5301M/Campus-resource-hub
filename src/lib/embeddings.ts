import { GoogleGenAI } from "@google/genai";
import { getEnv } from "./env";
import { splitIntoBoundedChunks } from "./extract";

function toPgVectorLiteral(values: number[] | undefined | null): string | null {
  if (!values || values.length === 0) return null;
  return `[${values.map((v) => Number(v.toFixed(6))).join(",")}]`;
}

export async function embedText(text: string): Promise<string | null> {
  const env = getEnv();
  if (!env.geminiApiKey || !text.trim()) {
    return null;
  }

  try {
    const ai = new GoogleGenAI({ apiKey: env.geminiApiKey });
    const response = await ai.models.embedContent({
      model: env.geminiEmbeddingModel,
      contents: text.slice(0, 8000),
      config: {
        outputDimensionality: env.embeddingDimensions,
      },
    });
    const values = response.embeddings?.[0]?.values;
    return toPgVectorLiteral(values);
  } catch (err) {
    console.warn("[EMBEDDINGS] Gemini embedding failed, falling back to full-text", {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Generates 1 file-level embedding + up to MAX_CHUNKS_PER_FILE (default 4)
 * chunk embeddings so pgvector storage stays compact (< 500 MB free tier).
 */
export async function generateFileAndChunkEmbeddings(params: {
  title: string;
  fileName: string;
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
    params.extractedText ? params.extractedText.slice(0, 3500) : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const fileEmbeddingLiteral = await embedText(summaryInput);
  const rawChunks = splitIntoBoundedChunks(params.extractedText);

  const chunks: Array<{
    index: number;
    content: string;
    embeddingLiteral: string | null;
  }> = [];

  for (let i = 0; i < rawChunks.length; i++) {
    const content = rawChunks[i];
    const embeddingLiteral = await embedText(content);
    chunks.push({
      index: i,
      content,
      embeddingLiteral,
    });
  }

  return { fileEmbeddingLiteral, chunks };
}
