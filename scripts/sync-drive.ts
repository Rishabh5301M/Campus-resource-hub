import { loadLocalEnv } from "./_env-loader";
import { getPool } from "../src/lib/db";
import { syncAllDriveAccounts } from "../src/lib/drive";

loadLocalEnv();

async function main() {
  console.log("Starting Google Drive sync for all configured accounts...");
  const summaries = await syncAllDriveAccounts();
  console.table(summaries);
  await getPool().end();
}

main().catch(async (err) => {
  console.error("Drive sync failed:", err);
  await getPool().end().catch(() => undefined);
  process.exit(1);
});
