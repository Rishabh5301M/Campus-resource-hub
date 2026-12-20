export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { ensureAutoSyncStarted } = await import("./lib/auto-sync");
    ensureAutoSyncStarted();
  }
}
