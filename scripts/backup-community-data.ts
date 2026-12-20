import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { loadLocalEnv } from "./_env-loader";
import { getPool, query } from "../src/lib/db";

loadLocalEnv();

const BACKUP_DIR = path.join(process.cwd(), "backups");
const MAX_BACKUPS_TO_KEEP = Number(process.env.BACKUP_RETENTION_COUNT || 12);

async function main() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });

  const [usersRes, votesRes, commentsRes] = await Promise.all([
    query(
      `SELECT id, email, name, avatar_url, role, created_at, last_login_at
       FROM users
       ORDER BY created_at ASC`
    ),
    query(
      `SELECT v.id, v.resource_id, r.account_name, r.drive_file_id, v.user_id, u.email AS user_email,
              v.value, v.created_at, v.updated_at
       FROM votes v
       JOIN resources r ON r.id = v.resource_id
       JOIN users u ON u.id = v.user_id
       ORDER BY v.created_at ASC`
    ),
    query(
      `SELECT c.id, c.resource_id, r.account_name, r.drive_file_id, c.user_id, u.email AS user_email,
              c.body, c.created_at, c.updated_at
       FROM comments c
       JOIN resources r ON r.id = c.resource_id
       JOIN users u ON u.id = c.user_id
       ORDER BY c.created_at ASC`
    ),
  ]);

  const exportedAt = new Date().toISOString();
  const payload = {
    schemaVersion: 1,
    exportedAt,
    counts: {
      users: usersRes.rows.length,
      votes: votesRes.rows.length,
      comments: commentsRes.rows.length,
    },
    users: usersRes.rows,
    votes: votesRes.rows,
    comments: commentsRes.rows,
  };

  const stamp = exportedAt.replace(/[:.]/g, "-");
  const outFile = path.join(BACKUP_DIR, `community-backup-${stamp}.json.gz`);
  const gzipped = zlib.gzipSync(Buffer.from(JSON.stringify(payload, null, 2), "utf8"));
  fs.writeFileSync(outFile, gzipped, { mode: 0o600 });

  const sha256 = crypto.createHash("sha256").update(gzipped).digest("hex");
  fs.writeFileSync(`${outFile}.sha256`, `${sha256}  ${path.basename(outFile)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });

  // Prune old backups beyond retention count
  const backupFiles = fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.startsWith("community-backup-") && f.endsWith(".json.gz"))
    .sort()
    .reverse();

  for (const stale of backupFiles.slice(MAX_BACKUPS_TO_KEEP)) {
    fs.rmSync(path.join(BACKUP_DIR, stale), { force: true });
    fs.rmSync(path.join(BACKUP_DIR, `${stale}.sha256`), { force: true });
  }

  console.log("Weekly community backup completed:", {
    file: outFile,
    sha256,
    counts: payload.counts,
  });

  await getPool().end();
}

main().catch(async (err) => {
  console.error("Community backup failed:", err);
  await getPool().end().catch(() => undefined);
  process.exit(1);
});
