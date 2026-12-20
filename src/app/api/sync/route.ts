import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { syncAllDriveAccounts } from "@/lib/drive";
import { getEnv } from "@/lib/env";

export async function POST(request: NextRequest) {
  const { syncApiSecret } = getEnv();
  const authHeader = request.headers.get("authorization") || "";
  const bearerValid =
    syncApiSecret.length > 0 && authHeader === `Bearer ${syncApiSecret}`;

  if (!bearerValid) {
    const user = await getCurrentUser();
    if (!user || user.role !== "admin") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  }

  try {
    const summaries = await syncAllDriveAccounts();
    return NextResponse.json({ ok: true, summaries });
  } catch (err) {
    console.error("[API SYNC ERROR]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Sync failed" },
      { status: 500 }
    );
  }
}
