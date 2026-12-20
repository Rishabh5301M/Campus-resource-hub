"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Database,
  HardDrive,
  Loader2,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";

interface HealthResponse {
  checkedAt: string;
  database: {
    connected: boolean;
    latencyMs: number;
    databaseSizeBytes: number;
    databaseLimitBytes: number;
    usagePercent: number;
    error: string | null;
  };
  tableCounts: Record<string, number>;
  driveAccounts: Array<{
    name: string;
    rootFolderCount: number;
    tokenValid: boolean;
    expiresAt: string | null;
    expiryWarning: string | null;
    driveUserEmail: string | null;
    storageLimitBytes: number | null;
    storageUsageBytes: number | null;
    error: string | null;
    lastSyncedAt: string | null;
    lastSyncError: string | null;
  }>;
  integrations: {
    gemini: {
      configured: boolean;
      embeddingModel: string;
    };
    clamav: {
      configured: boolean;
      available: boolean;
      host: string;
      port: number;
      message: string;
    };
    libreOffice: {
      configured: boolean;
      available: boolean;
      path: string;
      version: string | null;
      message: string;
    };
  };
  rateLimiting: {
    enabled: boolean;
  };
  autoSync: {
    intervalMinutes: number;
    active: boolean;
    running: boolean;
    lastRunAt: string | null;
    lastSuccessAt: string | null;
    lastError: string | null;
  };
  indexingProgress?: {
    totalIndexable: number;
    indexedCount: number;
    pendingCount: number;
    embeddedCount: number;
    chunksCount: number;
    geminiConfigured: boolean;
    embeddingModel: string;
  } | null;
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );
  return `${(bytes / 1024 ** idx).toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "Never";
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

const TABLE_LABELS: Record<string, string> = {
  users: "Users",
  activeResources: "Active Files",
  trashedResources: "Trashed Files",
  activeFolders: "Active Folders",
  trashedFolders: "Trashed Folders",
  votes: "Votes",
  comments: "Comments",
  openRequests: "Open Requests",
  fulfilledRequests: "Fulfilled Requests",
  auditLogs: "Audit Log Entries",
  reports: "Resource Reports",
};

export default function AdminHealthClient({ appName }: { appName: string }) {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [indexingBatch, setIndexingBatch] = useState<boolean>(false);
  const [indexMessage, setIndexMessage] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/health", { cache: "no-store" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || `Failed to load system health (HTTP ${res.status})`);
        return;
      }
      const data = (await res.json()) as HealthResponse;
      setHealth(data);
    } catch {
      setError("Network error while checking system health.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHealth();
  }, [loadHealth]);

  async function handleRunSyncNow() {
    setSyncing(true);
    setSyncMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/sync", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Manual Drive sync failed.");
        return;
      }
      if (data.skipped) {
        setSyncMessage("A background sync is already running; skipped duplicate run.");
      } else {
        setSyncMessage("Google Drive sync completed successfully.");
      }
      await loadHealth();
    } catch {
      setError("Network error while triggering Drive sync.");
    } finally {
      setSyncing(false);
    }
  }

  async function handleRunIndexBatch() {
    setIndexingBatch(true);
    setIndexMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/admin/index", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit: 10 }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Content indexing batch failed.");
        return;
      }
      if (data.result?.skipped) {
        setIndexMessage("An indexing batch is already running.");
      } else {
        setIndexMessage(
          `Indexed ${data.result?.processed ?? 0} file(s) (extracted: ${data.result?.succeeded ?? 0}, empty/scanned: ${data.result?.emptyText ?? 0}, failed: ${data.result?.failed ?? 0}). Remaining pending: ${data.result?.remainingCount ?? 0}.`
        );
      }
      await loadHealth();
    } catch {
      setError("Network error while running content indexing batch.");
    } finally {
      setIndexingBatch(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to {appName}</span>
            </Link>
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
                <Activity className="h-4 w-4" />
              </div>
              <div>
                <h1 className="text-base font-bold text-slate-900">
                  System Health &amp; Operations
                </h1>
                {health?.checkedAt && (
                  <p className="text-[11px] text-slate-500">
                    Last checked: {formatDateTime(health.checkedAt)}
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRunSyncNow}
              disabled={syncing || loading}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {syncing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              <span>{syncing ? "Syncing..." : "Run Drive Sync Now"}</span>
            </button>

            <button
              type="button"
              onClick={loadHealth}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </div>
        )}

        {syncMessage && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            {syncMessage}
          </div>
        )}

        {loading && !health ? (
          <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white py-16 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
            <span>Running live health checks...</span>
          </div>
        ) : health ? (
          <>
            {/* Database & Storage Budget */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Database className="h-5 w-5 text-emerald-600" />
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      PostgreSQL / Supabase Database
                    </h2>
                    <p className="text-xs text-slate-500">
                      Monitoring live footprint against Supabase 500 MB free tier
                    </p>
                  </div>
                </div>

                {health.database.connected ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Connected ({health.database.latencyMs} ms)
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-red-50 px-3 py-1 text-xs font-semibold text-red-700">
                    <XCircle className="h-3.5 w-3.5" />
                    Disconnected
                  </span>
                )}
              </div>

              {health.database.error ? (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
                  {health.database.error}
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-medium text-slate-700">
                    <span>
                      Database size: {formatBytes(health.database.databaseSizeBytes)} / 500.00 MB
                    </span>
                    <span>{health.database.usagePercent}% used</span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className={`h-full rounded-full transition-all ${
                        health.database.usagePercent >= 90
                          ? "bg-red-600"
                          : health.database.usagePercent >= 75
                            ? "bg-amber-500"
                            : "bg-emerald-600"
                      }`}
                      style={{
                        width: `${Math.min(100, Math.max(1, health.database.usagePercent))}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Row Counts */}
              <div className="grid grid-cols-2 gap-2.5 pt-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                {Object.entries(health.tableCounts).map(([key, count]) => (
                  <div
                    key={key}
                    className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5"
                  >
                    <p className="text-[11px] font-medium text-slate-500">
                      {TABLE_LABELS[key] || key}
                    </p>
                    <p className="mt-0.5 text-lg font-bold text-slate-900">
                      {count.toLocaleString()}
                    </p>
                  </div>
                ))}
              </div>
            </section>

            {/* Google Drive Accounts */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
              <div className="flex items-center gap-2.5">
                <HardDrive className="h-5 w-5 text-amber-500" />
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    Google Drive Accounts &amp; Token Health
                  </h2>
                  <p className="text-xs text-slate-500">
                    OAuth refresh token validity, expiry status, and incremental sync state
                  </p>
                </div>
              </div>

              {health.driveAccounts.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">
                  No Drive accounts configured.
                </div>
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  {health.driveAccounts.map((acc) => (
                    <div
                      key={acc.name}
                      className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-bold text-slate-900">
                            {acc.name}
                          </p>
                          <p className="text-xs text-slate-500">
                            {acc.driveUserEmail || "Account email unavailable"} •{" "}
                            {acc.rootFolderCount} root folder
                            {acc.rootFolderCount === 1 ? "" : "s"}
                          </p>
                        </div>

                        {acc.tokenValid ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Token Valid
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-0.5 text-[11px] font-semibold text-red-700">
                            <XCircle className="h-3.5 w-3.5" />
                            Token Invalid
                          </span>
                        )}
                      </div>

                      {acc.expiryWarning && (
                        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>{acc.expiryWarning}</span>
                        </div>
                      )}

                      {acc.lastSyncError && (
                        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                          Last sync error: {acc.lastSyncError}
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2 text-xs text-slate-600">
                        <div>
                          <span className="text-slate-400">Last synced:</span>{" "}
                          <span className="font-medium text-slate-800">
                            {formatDateTime(acc.lastSyncedAt)}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400">Access token exp:</span>{" "}
                          <span className="font-medium text-slate-800">
                            {acc.expiresAt ? formatDateTime(acc.expiresAt) : "—"}
                          </span>
                        </div>
                      </div>

                      {acc.storageLimitBytes && acc.storageUsageBytes !== null && (
                        <div className="space-y-1 pt-1">
                          <div className="flex justify-between text-[11px] text-slate-600">
                            <span>
                              Drive quota: {formatBytes(acc.storageUsageBytes)} /{" "}
                              {formatBytes(acc.storageLimitBytes)}
                            </span>
                            <span>
                              {(
                                (acc.storageUsageBytes / acc.storageLimitBytes) *
                                100
                              ).toFixed(1)}
                              %
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                            <div
                              className="h-full rounded-full bg-amber-500"
                              style={{
                                width: `${Math.min(
                                  100,
                                  (acc.storageUsageBytes / acc.storageLimitBytes) *
                                    100
                                )}%`,
                              }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Auto-Sync & Optional Services */}
            <div className="grid gap-4 md:grid-cols-2">
              {/* Auto-Sync Card */}
              <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Clock className="h-5 w-5 text-emerald-600" />
                    <h2 className="text-sm font-bold text-slate-900">
                      Scheduled Local Auto-Sync
                    </h2>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      health.autoSync.active
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {health.autoSync.active
                      ? `Every ${health.autoSync.intervalMinutes} min`
                      : "Disabled (0 min)"}
                  </span>
                </div>

                <div className="space-y-1.5 text-xs text-slate-600">
                  <p>
                    <span className="text-slate-400">Status:</span>{" "}
                    <span className="font-medium text-slate-800">
                      {health.autoSync.running ? "Syncing now..." : "Idle"}
                    </span>
                  </p>
                  <p>
                    <span className="text-slate-400">Last run:</span>{" "}
                    <span className="font-medium text-slate-800">
                      {formatDateTime(health.autoSync.lastRunAt)}
                    </span>
                  </p>
                  <p>
                    <span className="text-slate-400">Last success:</span>{" "}
                    <span className="font-medium text-slate-800">
                      {formatDateTime(health.autoSync.lastSuccessAt)}
                    </span>
                  </p>
                  {health.autoSync.lastError && (
                    <p className="text-red-700">
                      Last error: {health.autoSync.lastError}
                    </p>
                  )}
                </div>

                <p className="text-[11px] text-slate-500">
                  Configure <code className="rounded bg-slate-100 px-1">AUTO_SYNC_INTERVAL_MINUTES</code> in{" "}
                  <code className="rounded bg-slate-100 px-1">.env.local</code> (e.g.{" "}
                  <code className="rounded bg-slate-100 px-1">60</code> for hourly background sync).
                </p>
              </section>

              {/* Integrations & Protections Card */}
              <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
                <div className="flex items-center gap-2">
                  <Server className="h-5 w-5 text-slate-700" />
                  <h2 className="text-sm font-bold text-slate-900">
                    Optional Integrations &amp; Guards
                  </h2>
                </div>

                <ul className="space-y-2.5 text-xs">
                  <li className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-4 w-4 text-purple-600" />
                      <div>
                        <p className="font-semibold text-slate-800">Gemini API</p>
                        <p className="text-[11px] text-slate-500">
                          Model: {health.integrations.gemini.embeddingModel}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        health.integrations.gemini.configured
                          ? "bg-emerald-50 text-emerald-700"
                          : "bg-slate-200 text-slate-600"
                      }`}
                    >
                      {health.integrations.gemini.configured
                        ? "Configured"
                        : "Not set (FTS active)"}
                    </span>
                  </li>

                  <li className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-emerald-600" />
                      <div>
                        <p className="font-semibold text-slate-800">
                          Sliding-Window Rate Limiting
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Uploads, comments, reports, and search
                        </p>
                      </div>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        health.rateLimiting.enabled
                          ? "bg-emerald-50 text-emerald-700"
                          : "bg-amber-50 text-amber-700"
                      }`}
                    >
                      {health.rateLimiting.enabled ? "Enabled" : "Disabled"}
                    </span>
                  </li>

                  <li className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                    <div>
                      <p className="font-semibold text-slate-800">
                        ClamAV Virus Scanner
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {health.integrations.clamav.message}
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        health.integrations.clamav.available
                          ? "bg-emerald-50 text-emerald-700"
                          : health.integrations.clamav.configured
                            ? "bg-red-50 text-red-700"
                            : "bg-slate-200 text-slate-600"
                      }`}
                    >
                      {health.integrations.clamav.available
                        ? "Online"
                        : health.integrations.clamav.configured
                          ? "Unreachable"
                          : "Optional / Off"}
                    </span>
                  </li>

                  <li className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                    <div>
                      <p className="font-semibold text-slate-800">
                        LibreOffice (soffice)
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {health.integrations.libreOffice.message}
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        health.integrations.libreOffice.available
                          ? "bg-emerald-50 text-emerald-700"
                          : "bg-slate-200 text-slate-600"
                      }`}
                    >
                      {health.integrations.libreOffice.available
                        ? "Available"
                        : "Optional / Not Installed"}
                    </span>
                  </li>
                </ul>
              </section>
            </div>

            {/* Content Indexer Progress & Batch Trigger */}
            {health.indexingProgress && (
              <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Sparkles className="h-5 w-5 text-emerald-600" />
                    <div>
                      <h2 className="text-sm font-bold text-slate-900">
                        Background Content Indexer &amp; Vector Search
                      </h2>
                      <p className="text-xs text-slate-500">
                        Extracts capped PDF/DOCX text (25,000 chars), SimHash fingerprints, and{" "}
                        <code className="rounded bg-slate-100 px-1">
                          {health.indexingProgress.embeddingModel}
                        </code>{" "}
                        vectors (max 12 chunks/file)
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleRunIndexBatch}
                    disabled={
                      indexingBatch ||
                      loading ||
                      health.indexingProgress.pendingCount === 0
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {indexingBatch ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {indexingBatch
                        ? "Indexing batch..."
                        : health.indexingProgress.pendingCount === 0
                          ? "All Files Indexed"
                          : "Index Next 10 Files"}
                    </span>
                  </button>
                </div>

                {indexMessage && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
                    {indexMessage}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                    <p className="text-[11px] font-medium text-slate-500">
                      Indexable Docs
                    </p>
                    <p className="text-lg font-bold text-slate-900">
                      {health.indexingProgress.totalIndexable}
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                    <p className="text-[11px] font-medium text-slate-500">
                      Indexed
                    </p>
                    <p className="text-lg font-bold text-emerald-700">
                      {health.indexingProgress.indexedCount}
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                    <p className="text-[11px] font-medium text-slate-500">
                      Pending
                    </p>
                    <p className="text-lg font-bold text-amber-700">
                      {health.indexingProgress.pendingCount}
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                    <p className="text-[11px] font-medium text-slate-500">
                      With Embeddings
                    </p>
                    <p className="text-lg font-bold text-slate-900">
                      {health.indexingProgress.embeddedCount}
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                    <p className="text-[11px] font-medium text-slate-500">
                      Chunk Vectors
                    </p>
                    <p className="text-lg font-bold text-slate-900">
                      {health.indexingProgress.chunksCount}
                    </p>
                  </div>
                </div>

                <p className="text-[11px] text-slate-500">
                  Run <code className="rounded bg-slate-100 px-1">npm run index:content</code> in your terminal to index all remaining documents in batches, and{" "}
                  <code className="rounded bg-slate-100 px-1">npm run tag:backfill</code> to auto-tag existing synced files.
                </p>
              </section>
            )}
          </>
        ) : null}
      </main>
    </div>
  );
}
