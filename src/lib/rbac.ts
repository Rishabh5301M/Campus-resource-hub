import { NextResponse } from "next/server";
import { getCurrentUser, isAdminEmail, type SessionUser } from "./auth";

export type UserRole = "viewer" | "contributor" | "moderator" | "admin";

export const VALID_USER_ROLES: readonly UserRole[] = [
  "viewer",
  "contributor",
  "moderator",
  "admin",
] as const;

export const ROLE_RANK: Record<UserRole, number> = {
  viewer: 0,
  contributor: 1,
  moderator: 2,
  admin: 3,
};

/**
 * Normalizes legacy and current role strings into the canonical 4-tier RBAC hierarchy.
 */
export function normalizeUserRole(
  rawRole: string | null | undefined,
  email?: string | null
): UserRole {
  if (isAdminEmail(email)) {
    return "admin";
  }
  switch (rawRole) {
    case "viewer":
      return "viewer";
    case "moderator":
      return "moderator";
    case "admin":
      return "admin";
    case "contributor":
    case "student":
    case "faculty":
    default:
      return "contributor";
  }
}

export function isValidUserRole(value: unknown): value is UserRole {
  return (
    typeof value === "string" &&
    (VALID_USER_ROLES as readonly string[]).includes(value)
  );
}

/**
 * Checks whether a user's role satisfies `viewer < contributor < moderator < admin`.
 */
export function hasMinimumRole(
  userRole: UserRole | string | null | undefined,
  requiredRole: UserRole,
  email?: string | null
): boolean {
  const normalized = normalizeUserRole(userRole, email);
  return ROLE_RANK[normalized] >= ROLE_RANK[requiredRole];
}

export function canContribute(role: UserRole | string | null | undefined): boolean {
  return hasMinimumRole(role, "contributor");
}

export function canModerate(role: UserRole | string | null | undefined): boolean {
  return hasMinimumRole(role, "moderator");
}

export function isAdminRole(role: UserRole | string | null | undefined): boolean {
  return hasMinimumRole(role, "admin");
}

export type RoleGuardResult =
  | { ok: true; user: SessionUser }
  | { ok: false; status: 401 | 403; error: string };

/**
 * Enforces the minimum RBAC role for a Next.js route handler or server component.
 */
export async function requireRole(minRole: UserRole): Promise<RoleGuardResult> {
  const user = await getCurrentUser();
  if (!user) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  const effectiveRole = normalizeUserRole(user.role, user.email);
  if (!hasMinimumRole(effectiveRole, minRole, user.email)) {
    return {
      ok: false,
      status: 403,
      error: `Forbidden: requires ${minRole} role`,
    };
  }

  return { ok: true, user: { ...user, role: effectiveRole } };
}

export function roleGuardErrorResponse(guard: {
  status: 401 | 403;
  error: string;
}) {
  return NextResponse.json({ error: guard.error }, { status: guard.status });
}
