import fs from "node:fs";
import net from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { NextResponse } from "next/server";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { getEnv } from "@/lib/env";
import { query } from "@/lib/db";
import { checkDriveAccountHealth } from "@/lib/drive";
import { getAutoSyncStatus } from "@/lib/auto-sync";
import { getIndexingProgress } from "@/lib/indexer";

export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);
const FREE_TIER_LIMIT_BYTES = 500 * 1024 * 1024;

async function checkClamAv(host: string, port: number): Promise<{
  configured: boolean;
  available: boolean;
  host: string;
  port: number;
  message: string;
}> {
  if (!host) {
    return {
      configured: false,
      available: false,
      host: "",
      port,
      message: "CLAMAV_HOST not set (optional)",
    };
  }

  const available = await new Promise<boolean>((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };

    socket.setTimeout(1200);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect(port, host);
  });

  return {
    configured: true,
    available,
    host,
    port,
    message: available
      ? `Connected to clamd at ${host}:${port}`
      : `Unreachable at ${host}:${port}`,
  };
}

async function checkLibreOffice(configuredPath: string): Promise<{
  configured: boolean;
  available: boolean;
  path: string;
  version: string | null;
  message: string;
}> {
  const candidates = configuredPath
    ? [configuredPath]
    : [
        "soffice",
        "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
        "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe",
        "/usr/bin/soffice",
      ];

  for (const candidate of candidates) {
    if (
      (candidate.includes("\\") || candidate.includes("/")) &&
      !fs.existsSync(candidate)
    ) {
      continue;
    }

    try {
      const { stdout } = await execFileAsync(candidate, ["--version"], {
        timeout: 1500,
      });
      const version = stdout.trim() || "Detected";
      return {
        configured: Boolean(configuredPath),
        available: true,
        path: candidate,
        version,
        message: version,
      };
    } catch {
      continue;
    }
  }

  return {
    configured: Boolean(configuredPath),
    available: false,
    path: configuredPath || "soffice",
    version: null,
    message: configuredPath
      ? `Not executable at ${configuredPath}`
      : "SOFFICE_PATH not set and soffice not found in PATH (optional)",
  };
}

export async function GET() {
  const auth = await requireRole("admin");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const env = getEnv();
  const dbStart = performance.now();

  let dbHealth: {
    connected: boolean;
    latencyMs: number;
    databaseSizeBytes: number;
    databaseLimitBytes: number;
    usagePercent: number;
    error: string | null;
  } = {
    connected: false,
    latencyMs: 0,
    databaseSizeBytes: 0,
    databaseLimitBytes: FREE_TIER_LIMIT_BYTES,
    usagePercent: 0,
    error: null,
  };

  let tableCounts: Record<string, number> = {};
  let syncRows: Array<{
    account_name: string;
    last_synced_at: string | null;
    last_error: string | null;
  }> = [];

  try {
    const [sizeRes, countsRes, syncStateRes] = await Promise.all([
      query<{ size_bytes: string }>(
        `SELECT pg_database_size(current_database())::bigint AS size_bytes`
      ),
      query<{
        users_count: number;
        active_folders_count: number;
        deleted_folders_count: number;
        active_resources_count: number;
        deleted_resources_count: number;
        votes_count: number;
        comments_count: number;
        open_requests_count: number;
        fulfilled_requests_count: number;
        audit_logs_count: number;
        reports_count: number;
      }>(
        `SELECT
           (SELECT COUNT(*)::int FROM users) AS users_count,
           (SELECT COUNT(*)::int FROM drive_folders WHERE is_deleted = FALSE) AS active_folders_count,
           (SELECT COUNT(*)::int FROM drive_folders WHERE is_deleted = TRUE) AS deleted_folders_count,
           (SELECT COUNT(*)::int FROM resources WHERE is_deleted = FALSE) AS active_resources_count,
           (SELECT COUNT(*)::int FROM resources WHERE is_deleted = TRUE) AS deleted_resources_count,
           (SELECT COUNT(*)::int FROM votes) AS votes_count,
           (SELECT COUNT(*)::int FROM comments) AS comments_count,
           (SELECT COUNT(*)::int FROM note_requests WHERE status = 'open') AS open_requests_count,
           (SELECT COUNT(*)::int FROM note_requests WHERE status = 'fulfilled') AS fulfilled_requests_count,
           (SELECT COUNT(*)::int FROM admin_audit_logs) AS audit_logs_count,
           (SELECT COUNT(*)::int FROM resource_reports) AS reports_count`
      ),
      query<{
        account_name: string;
        last_synced_at: string | null;
        last_error: string | null;
      }>(`SELECT account_name, last_synced_at, last_error FROM drive_sync_state`),
    ]);

    const sizeBytes = Number(sizeRes.rows[0]?.size_bytes || 0);
    dbHealth = {
      connected: true,
      latencyMs: Math.round(performance.now() - dbStart),
      databaseSizeBytes: sizeBytes,
      databaseLimitBytes: FREE_TIER_LIMIT_BYTES,
      usagePercent: Number(
        ((sizeBytes / FREE_TIER_LIMIT_BYTES) * 100).toFixed(2)
      ),
      error: null,
    };

    const c = countsRes.rows[0];
    if (c) {
      tableCounts = {
        users: c.users_count,
        activeFolders: c.active_folders_count,
        trashedFolders: c.deleted_folders_count,
        activeResources: c.active_resources_count,
        trashedResources: c.deleted_resources_count,
        votes: c.votes_count,
        comments: c.comments_count,
        openRequests: c.open_requests_count,
        fulfilledRequests: c.fulfilled_requests_count,
        auditLogs: c.audit_logs_count,
        reports: c.reports_count,
      };
    }

    syncRows = syncStateRes.rows;
  } catch (err) {
    dbHealth = {
      ...dbHealth,
      latencyMs: Math.round(performance.now() - dbStart),
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const syncByAccount = new Map(syncRows.map((s) => [s.account_name, s]));

  const [driveAccounts, clamav, libreOffice, indexingProgress] = await Promise.all([
    Promise.all(
      env.driveAccounts.map(async (account) => {
        const tokenHealth = await checkDriveAccountHealth(account);
        const sync = syncByAccount.get(account.name);
        return {
          ...tokenHealth,
          lastSyncedAt: sync?.last_synced_at || null,
          lastSyncError: sync?.last_error || null,
        };
      })
    ),
    checkClamAv(env.clamavHost, env.clamavPort),
    checkLibreOffice(env.sofficePath),
    getIndexingProgress().catch(() => null),
  ]);

  return NextResponse.json({
    checkedAt: new Date().toISOString(),
    database: dbHealth,
    tableCounts,
    driveAccounts,
    integrations: {
      gemini: {
        configured: Boolean(env.geminiApiKey),
        embeddingModel:
          env.geminiEmbeddingModel === "gemini-embedding-001"
            ? "gemini-embedding-001"
            : "gemini-embedding-2",
      },
      clamav,
      libreOffice,
    },
    rateLimiting: {
      enabled: env.rateLimitEnabled,
    },
    autoSync: getAutoSyncStatus(),
    indexingProgress,
  });
}
