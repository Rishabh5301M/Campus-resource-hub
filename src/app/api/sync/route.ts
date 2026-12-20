import { NextRequest, NextResponse } from "next/server";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { runGuardedDriveSync } from "@/lib/auto-sync";
import { getEnv } from "@/lib/env";

export async function POST(request: NextRequest) {
  const { syncApiSecret } = getEnv();
  const authHeader = request.headers.get("authorization") || "";
  const bearerValid =
    syncApiSecret.length > 0 && authHeader === `Bearer ${syncApiSecret}`;

  if (!bearerValid) {
    const auth = await requireRole("admin");
    if (!auth.ok) {
      return roleGuardErrorResponse(auth);
    }
  }

  try {
    const result = await runGuardedDriveSync("manual");
    return NextResponse.json({
      ok: true,
      skipped: result.skipped,
      summaries: result.summaries,
    });
  } catch (err) {
    console.error("[API SYNC ERROR]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Sync failed" },
      { status: 500 }
    );
  }
}
