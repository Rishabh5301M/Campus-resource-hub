import { getEnv } from "./env";
import { syncAllDriveAccounts, type AccountSyncSummary } from "./drive";

export interface AutoSyncStatus {
  intervalMinutes: number;
  active: boolean;
  running: boolean;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
}

interface AutoSyncState {
  timer: ReturnType<typeof setInterval> | null;
  startedIntervalMinutes: number;
  running: boolean;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
}

declare global {
  // eslint-disable-next-line no-var
  var __resourceHubAutoSyncState: AutoSyncState | undefined;
}

function getState(): AutoSyncState {
  if (!globalThis.__resourceHubAutoSyncState) {
    globalThis.__resourceHubAutoSyncState = {
      timer: null,
      startedIntervalMinutes: 0,
      running: false,
      lastRunAt: null,
      lastSuccessAt: null,
      lastError: null,
    };
  }
  return globalThis.__resourceHubAutoSyncState;
}

/**
 * Runs a synchronized Drive sync pass guarded by an in-process lock so
 * scheduled and manual sync triggers cannot overlap.
 */
export async function runGuardedDriveSync(
  source: "scheduled" | "manual" = "manual"
): Promise<{
  skipped: boolean;
  summaries: AccountSyncSummary[];
}> {
  const state = getState();
  if (state.running) {
    console.warn(`[DRIVE_SYNC] Skipping ${source} sync; another sync is running.`);
    return { skipped: true, summaries: [] };
  }

  state.running = true;
  state.lastRunAt = new Date().toISOString();

  try {
    const summaries = await syncAllDriveAccounts();
    state.lastSuccessAt = new Date().toISOString();
    state.lastError = null;
    if (source === "scheduled") {
      console.info("[AUTO_SYNC] Completed scheduled Drive sync", {
        accounts: summaries.map((s) => ({
          account: s.accountName,
          mode: s.mode,
          changes: s.changesProcessed,
        })),
      });
    }
    return { skipped: false, summaries };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    state.lastError = message;
    console.error(`[DRIVE_SYNC] ${source} sync failed:`, err);
    throw err;
  } finally {
    state.running = false;
  }
}

/**
 * Starts the optional background interval sync when `AUTO_SYNC_INTERVAL_MINUTES > 0`.
 * Guarded on `globalThis` so HMR/re-imports never register duplicate timers.
 */
export function ensureAutoSyncStarted(): AutoSyncStatus {
  const { autoSyncIntervalMinutes, driveAccounts } = getEnv();
  const state = getState();

  if (autoSyncIntervalMinutes <= 0 || driveAccounts.length === 0) {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
      state.startedIntervalMinutes = 0;
    }
    return getAutoSyncStatus();
  }

  if (state.timer && state.startedIntervalMinutes === autoSyncIntervalMinutes) {
    return getAutoSyncStatus();
  }

  if (state.timer) {
    clearInterval(state.timer);
  }

  const intervalMs = autoSyncIntervalMinutes * 60_000;
  state.startedIntervalMinutes = autoSyncIntervalMinutes;
  state.timer = setInterval(() => {
    void runGuardedDriveSync("scheduled").catch(() => undefined);
  }, intervalMs);

  // Avoid keeping a standalone CLI process alive solely due to this timer
  if (typeof state.timer === "object" && "unref" in state.timer) {
    state.timer.unref();
  }

  console.info(
    `[AUTO_SYNC] Enabled local scheduled Drive sync every ${autoSyncIntervalMinutes} minute(s).`
  );

  return getAutoSyncStatus();
}

export function getAutoSyncStatus(): AutoSyncStatus {
  const { autoSyncIntervalMinutes, driveAccounts } = getEnv();
  const state = getState();
  return {
    intervalMinutes: autoSyncIntervalMinutes,
    active:
      Boolean(state.timer) &&
      autoSyncIntervalMinutes > 0 &&
      driveAccounts.length > 0,
    running: state.running,
    lastRunAt: state.lastRunAt,
    lastSuccessAt: state.lastSuccessAt,
    lastError: state.lastError,
  };
}
