import { loadLocalEnv } from "./_env-loader";
import { getPool } from "../src/lib/db";
import {
  getIndexingProgress,
  runContentIndexBatch,
} from "../src/lib/indexer";

loadLocalEnv();

function parseMaxArg(): number | null {
  for (const arg of process.argv.slice(2)) {
    const m = arg.match(/^--limit=(\d+)$/);
    if (m) return Math.max(1, Number(m[1]));
  }
  return null;
}

async function main() {
  const maxTotal = parseMaxArg();
  const initial = await getIndexingProgress();
  console.log(
    `Content Indexer starting (model=${initial.embeddingModel}, gemini=${
      initial.geminiConfigured ? "configured" : "not-set"
    }): ${initial.indexedCount}/${initial.totalIndexable} indexed, ${initial.pendingCount} pending.`
  );

  if (initial.pendingCount === 0) {
    console.log("All indexable resources are already up to date.");
    await getPool().end();
    return;
  }

  let totalProcessed = 0;
  let totalSucceeded = 0;
  let totalEmpty = 0;
  let totalFailed = 0;
  const BATCH_SIZE = 10;

  while (true) {
    const remainingBudget =
      maxTotal !== null ? Math.min(BATCH_SIZE, maxTotal - totalProcessed) : BATCH_SIZE;
    if (remainingBudget <= 0) break;

    const batch = await runContentIndexBatch({
      limit: remainingBudget,
      onItemProcessed: (item, idx, total) => {
        const tag =
          item.status === "failed"
            ? `FAILED (${item.error || "unknown error"})`
            : item.status === "empty_text"
              ? `EMPTY_TEXT (emb=${item.hasFileEmbedding})`
              : `OK (${item.extractedChars} chars, ${item.chunksStored} chunks, emb=${item.hasFileEmbedding})`;
        console.log(
          `  [${totalProcessed + idx}/${totalProcessed + total}] ${item.fileName} -> ${tag}`
        );
      },
    });

    if (batch.skipped || batch.processed === 0) {
      break;
    }

    totalProcessed += batch.processed;
    totalSucceeded += batch.succeeded;
    totalEmpty += batch.emptyText;
    totalFailed += batch.failed;

    console.log(
      `Batch finished: processed=${batch.processed}, remainingPending=${batch.remainingCount}`
    );

    if (batch.remainingCount === 0) {
      break;
    }
  }

  console.log(
    `Content indexing complete: processed=${totalProcessed}, indexed=${totalSucceeded}, emptyText=${totalEmpty}, failed=${totalFailed}.`
  );
  await getPool().end();
}

main().catch(async (err) => {
  console.error("Content indexer failed:", err);
  await getPool().end().catch(() => undefined);
  process.exit(1);
});
