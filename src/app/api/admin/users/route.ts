import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { invalidateUserRoleCache, isAdminEmail } from "@/lib/auth";
import {
  requireRole,
  roleGuardErrorResponse,
  VALID_USER_ROLES,
} from "@/lib/rbac";
import { getRequestIp, recordAuditLog } from "@/lib/audit";
import { query } from "@/lib/db";

export const dynamic = "force-dynamic";

const updateRoleSchema = z.object({
  userId: z.string().uuid("Invalid user ID"),
  role: z.enum(VALID_USER_ROLES as [string, ...string[]]),
});

export async function GET() {
  const auth = await requireRole("admin");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const res = await query<{
    id: string;
    email: string;
    name: string;
    role: string;
    reputation_score: number;
    created_at: string;
    last_login_at: string;
  }>(
    `SELECT id, email, name, role, reputation_score, created_at, last_login_at
     FROM users
     ORDER BY last_login_at DESC
     LIMIT 500`
  );

  return NextResponse.json({
    users: res.rows.map((u) => ({
      ...u,
      isEnvAdmin: isAdminEmail(u.email),
    })),
  });
}

export async function PATCH(request: NextRequest) {
  const auth = await requireRole("admin");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const body = await request.json().catch(() => null);
  const parsed = updateRoleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid role payload" },
      { status: 400 }
    );
  }

  const { userId, role } = parsed.data;
  const targetRes = await query<{
    id: string;
    email: string;
    role: string;
  }>(`SELECT id, email, role FROM users WHERE id = $1 LIMIT 1`, [userId]);

  if (targetRes.rows.length === 0) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const target = targetRes.rows[0];
  if (isAdminEmail(target.email) && role !== "admin") {
    return NextResponse.json(
      {
        error:
          "This user is configured in ADMIN_EMAILS and cannot be demoted below admin.",
      },
      { status: 400 }
    );
  }

  if (target.id === auth.user.id && role !== "admin") {
    return NextResponse.json(
      { error: "You cannot demote your own admin role." },
      { status: 400 }
    );
  }

  const updated = await query<{ id: string; email: string; role: string }>(
    `UPDATE users
     SET role = $2
     WHERE id = $1
     RETURNING id, email, role`,
    [userId, role]
  );

  invalidateUserRoleCache(userId);

  await recordAuditLog({
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    actorRole: auth.user.role,
    action: "user.role_change",
    targetType: "user",
    targetId: userId,
    targetLabel: target.email,
    details: { previousRole: target.role, newRole: role },
    ipAddress: getRequestIp(request),
  });

  return NextResponse.json({ user: updated.rows[0] });
}
