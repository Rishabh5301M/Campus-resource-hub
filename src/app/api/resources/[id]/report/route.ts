import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { enforceRateLimit } from "@/lib/rate-limit";
import { query } from "@/lib/db";

const reportSchema = z.object({
  reason: z.string().trim().min(1, "Report reason is required").max(200),
  details: z.string().trim().max(1000).optional().default(""),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("contributor");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }
  const user = auth.user;

  const rateLimited = enforceRateLimit(request, "reports", user.id);
  if (rateLimited) {
    return rateLimited;
  }

  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = reportSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid report input" },
      { status: 400 }
    );
  }

  const resourceCheck = await query<{ id: string }>(
    `SELECT id FROM resources WHERE id = $1 AND is_deleted = FALSE LIMIT 1`,
    [id]
  );
  if (resourceCheck.rows.length === 0) {
    return NextResponse.json({ error: "Resource not found" }, { status: 404 });
  }

  const inserted = await query<{ id: string; status: string; created_at: string }>(
    `INSERT INTO resource_reports (resource_id, reporter_user_id, reason, details)
     VALUES ($1, $2, $3, $4)
     RETURNING id, status, created_at`,
    [id, user.id, parsed.data.reason, parsed.data.details]
  );

  return NextResponse.json({ report: inserted.rows[0] }, { status: 201 });
}
