import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { enforceRateLimit } from "@/lib/rate-limit";
import { query } from "@/lib/db";

const commentSchema = z.object({
  body: z.string().trim().min(1, "Comment cannot be empty").max(2000),
});

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("viewer");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const { id } = await context.params;
  const res = await query(
    `SELECT c.id, c.body, c.created_at, u.email AS author_email, u.avatar_url AS author_avatar
     FROM comments c
     JOIN users u ON u.id = c.user_id
     WHERE c.resource_id = $1
     ORDER BY c.created_at ASC`,
    [id]
  );

  return NextResponse.json({ comments: res.rows });
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("contributor");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }
  const user = auth.user;

  const rateLimited = enforceRateLimit(request, "comments", user.id);
  if (rateLimited) {
    return rateLimited;
  }

  const { id } = await context.params;
  const json = await request.json().catch(() => null);
  const parsed = commentSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid comment" },
      { status: 400 }
    );
  }

  const inserted = await query<{ id: string; body: string; created_at: string }>(
    `INSERT INTO comments (resource_id, user_id, body)
     VALUES ($1, $2, $3)
     RETURNING id, body, created_at`,
    [id, user.id, parsed.data.body]
  );

  return NextResponse.json(
    {
      comment: {
        ...inserted.rows[0],
        author_email: user.email,
        author_avatar: user.avatarUrl,
      },
    },
    { status: 201 }
  );
}
