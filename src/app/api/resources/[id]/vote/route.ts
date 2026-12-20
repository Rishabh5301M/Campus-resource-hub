import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { query } from "@/lib/db";

const voteSchema = z.object({
  value: z.union([z.literal(-1), z.literal(0), z.literal(1)]),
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

  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = voteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid vote value" }, { status: 400 });
  }

  if (parsed.data.value === 0) {
    await query(
      `DELETE FROM votes WHERE resource_id = $1 AND user_id = $2`,
      [id, user.id]
    );
  } else {
    await query(
      `INSERT INTO votes (resource_id, user_id, value, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (resource_id, user_id) DO UPDATE
         SET value = EXCLUDED.value,
             updated_at = NOW()`,
      [id, user.id, parsed.data.value]
    );
  }

  const scoreRes = await query<{ score: number }>(
    `SELECT COALESCE(SUM(value), 0)::int AS score FROM votes WHERE resource_id = $1`,
    [id]
  );

  return NextResponse.json({
    score: scoreRes.rows[0]?.score ?? 0,
    userVote: parsed.data.value,
  });
}
