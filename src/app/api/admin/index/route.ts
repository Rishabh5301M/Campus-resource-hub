import { NextRequest, NextResponse } from "next/server";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { getRequestIp, recordAuditLog } from "@/lib/audit";
import { getIndexingProgress, runContentIndexBatch } from "@/lib/indexer";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireRole("admin");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const progress = await getIndexingProgress();
  return NextResponse.json({ progress });
}

export async function POST(request: NextRequest) {
  const auth = await requireRole("admin");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const body = await request.json().catch(() => ({}));
  const requestedLimit = Number((body as { limit?: number })?.limit || 10);
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(Math.floor(requestedLimit), 1), 25)
    : 10;

  try {
    const result = await runContentIndexBatch({ limit });
    const progress = await getIndexingProgress();

    await recordAuditLog({
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: auth.user.role,
      action: "bulk.action",
      targetType: "content_index",
      targetLabel: `Indexed ${result.processed} files`,
      details: {
        limit,
        processed: result.processed,
        succeeded: result.succeeded,
        emptyText: result.emptyText,
        failed: result.failed,
        remainingCount: result.remainingCount,
      },
      ipAddress: getRequestIp(request),
    });

    return NextResponse.json({ ok: true, result, progress });
  } catch (err) {
    console.error("[ADMIN INDEX BATCH ERROR]", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Content indexing batch failed",
      },
      { status: 500 }
    );
  }
}
