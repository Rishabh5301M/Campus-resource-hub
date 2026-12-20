import crypto from "node:crypto";
import { cookies } from "next/headers";
import { OAuth2Client } from "google-auth-library";
import { SignJWT, jwtVerify } from "jose";
import { getEnv } from "./env";
import { query } from "./db";

export const SESSION_COOKIE_NAME = "resource_hub_session";
export const OAUTH_STATE_COOKIE_NAME = "resource_hub_oauth_state";
export const OAUTH_NONCE_COOKIE_NAME = "resource_hub_oauth_nonce";

export type AuthRole = "viewer" | "contributor" | "moderator" | "admin";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  role: AuthRole;
}

declare global {
  // eslint-disable-next-line no-var
  var __resourceHubRoleCache:
    | Map<string, { role: AuthRole; expiresAt: number }>
    | undefined;
}

function getRoleCache() {
  if (!globalThis.__resourceHubRoleCache) {
    globalThis.__resourceHubRoleCache = new Map();
  }
  return globalThis.__resourceHubRoleCache;
}

export function invalidateUserRoleCache(userId: string): void {
  getRoleCache().delete(userId);
}

function coerceSessionRole(raw: unknown): AuthRole {
  if (
    raw === "viewer" ||
    raw === "contributor" ||
    raw === "moderator" ||
    raw === "admin"
  ) {
    return raw;
  }
  return "contributor";
}

export class NonCollegeEmailError extends Error {
  constructor(message = "Only authorized institutional email IDs are accepted") {
    super(message);
    this.name = "NonCollegeEmailError";
  }
}

function getJwtKey(): Uint8Array {
  const { sessionSecret } = getEnv();
  if (!sessionSecret || sessionSecret.length < 32) {
    throw new Error("SESSION_SECRET must be set and at least 32 characters long");
  }
  return new TextEncoder().encode(sessionSecret);
}

function getStudentOAuthClient(): OAuth2Client {
  const { googleClientId, googleClientSecret, appUrl } = getEnv();
  if (!googleClientId || !googleClientSecret) {
    throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured");
  }
  return new OAuth2Client(
    googleClientId,
    googleClientSecret,
    `${appUrl}/api/auth/callback`
  );
}

/**
 * Builds the Google Sign-In authorization URL.
 * - Requests ONLY basic scopes (openid, email, profile). Never Drive scopes.
 * - Passes `hd` only when restricted to a single non-wildcard domain.
 */
export function buildStudentSignInUrl(): {
  url: string;
  state: string;
  nonce: string;
} {
  const env = getEnv();
  const client = getStudentOAuthClient();
  const state = crypto.randomBytes(24).toString("hex");
  const nonce = crypto.randomBytes(24).toString("hex");

  const singleDomain =
    !env.allowAnyEmailDomain && env.allowedEmailDomains.length === 1
      ? env.allowedEmailDomains[0]
      : undefined;

  const url = client.generateAuthUrl({
    access_type: "online",
    scope: ["openid", "email", "profile"],
    ...(singleDomain ? { hd: singleDomain } : {}),
    prompt: "select_account",
    state,
    nonce,
  });

  return { url, state, nonce };
}

export function isAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  return getEnv().adminEmails.includes(normalized);
}

/**
 * Checks whether the verified Google ID token is:
 * - Listed in ADMIN_EMAILS (always allowed, regardless of domain restrictions),
 * - Listed in EXTRA_ALLOWED_EMAILS (teachers/guests),
 * - Allowed by ALLOWED_EMAIL_DOMAINS (including "*" / empty for any Google account).
 */
export function isAuthorizedEmailClaims(params: {
  email: string;
  emailVerified: boolean;
  hd?: string;
}): { allowed: boolean; role: AuthRole } {
  const env = getEnv();
  if (!params.emailVerified) {
    return { allowed: false, role: "contributor" };
  }

  const normalizedEmail = params.email.trim().toLowerCase();
  const domainPart = normalizedEmail.split("@")[1] || "";

  if (env.adminEmails.includes(normalizedEmail)) {
    return { allowed: true, role: "admin" };
  }

  if (env.extraAllowedEmails.includes(normalizedEmail)) {
    return { allowed: true, role: "contributor" };
  }

  if (env.allowAnyEmailDomain) {
    return { allowed: true, role: "contributor" };
  }

  const hdClaim = (params.hd || "").trim().toLowerCase();
  const matchesAllowedDomain = env.allowedEmailDomains.some(
    (allowedDomain) =>
      domainPart === allowedDomain &&
      (allowedDomain === "gmail.com" || hdClaim === allowedDomain)
  );

  if (matchesAllowedDomain) {
    return { allowed: true, role: "contributor" };
  }

  return { allowed: false, role: "contributor" };
}

/**
 * Exchanges the OAuth authorization code, cryptographically verifies the Google
 * ID token server-side, enforces domain/allowlist checks, and upserts the user.
 */
export async function verifyStudentGoogleCallback(params: {
  code: string;
  expectedNonce?: string;
}): Promise<SessionUser> {
  const env = getEnv();
  const client = getStudentOAuthClient();

  const { tokens } = await client.getToken(params.code);
  if (!tokens.id_token) {
    throw new Error("Google OAuth response did not include an id_token");
  }

  const ticket = await client.verifyIdToken({
    idToken: tokens.id_token,
    audience: env.googleClientId,
  });

  const payload = ticket.getPayload();
  if (!payload || !payload.email) {
    throw new Error("Invalid Google ID token payload");
  }

  if (params.expectedNonce && payload.nonce !== params.expectedNonce) {
    throw new Error("OAuth nonce mismatch");
  }

  const authCheck = isAuthorizedEmailClaims({
    email: payload.email,
    emailVerified: Boolean(payload.email_verified),
    hd: payload.hd,
  });

  if (!authCheck.allowed) {
    throw new NonCollegeEmailError(
      "Only authorized institutional email IDs are accepted"
    );
  }

  const normalizedEmail = payload.email.trim().toLowerCase();
  const displayName = payload.name?.trim() || normalizedEmail.split("@")[0];
  const avatarUrl = payload.picture || null;

  const result = await query<{
    id: string;
    email: string;
    name: string;
    avatar_url: string | null;
    role: string;
  }>(
    `INSERT INTO users (email, name, avatar_url, role, last_login_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (email) DO UPDATE
       SET name = EXCLUDED.name,
           avatar_url = EXCLUDED.avatar_url,
           role = CASE
             WHEN EXCLUDED.role = 'admin' THEN 'admin'
             WHEN users.role IN ('viewer', 'contributor', 'moderator', 'admin') THEN users.role
             ELSE 'contributor'
           END,
           last_login_at = NOW()
     RETURNING id, email, name, avatar_url, role`,
    [normalizedEmail, displayName, avatarUrl, authCheck.role]
  );

  const row = result.rows[0];
  const resolvedRole = coerceSessionRole(row.role);
  invalidateUserRoleCache(row.id);

  return {
    id: row.id,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatar_url,
    role: resolvedRole,
  };
}

export async function signSessionToken(user: SessionUser): Promise<string> {
  return new SignJWT({
    email: user.email,
    name: user.name,
    avatarUrl: user.avatarUrl,
    role: user.role,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(getJwtKey());
}

export async function verifySessionToken(
  token: string
): Promise<SessionUser | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtKey());
    if (!payload.sub || typeof payload.email !== "string") {
      return null;
    }
    return {
      id: payload.sub,
      email: payload.email,
      name: typeof payload.name === "string" ? payload.name : payload.email,
      avatarUrl: typeof payload.avatarUrl === "string" ? payload.avatarUrl : null,
      role: coerceSessionRole(payload.role),
    };
  } catch {
    return null;
  }
}

export async function getCurrentUser(): Promise<SessionUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  const user = await verifySessionToken(token);
  if (!user) return null;
  if (isAdminEmail(user.email)) {
    return { ...user, role: "admin" };
  }

  const cache = getRoleCache();
  const cached = cache.get(user.id);
  if (cached && cached.expiresAt > Date.now()) {
    return { ...user, role: cached.role };
  }

  try {
    const dbRes = await query<{ role: string }>(
      `SELECT role FROM users WHERE id = $1 LIMIT 1`,
      [user.id]
    );
    const dbRole = dbRes.rows[0]?.role;
    const resolved = dbRole
      ? coerceSessionRole(dbRole)
      : user.role === "admin"
        ? "contributor"
        : user.role;
    cache.set(user.id, { role: resolved, expiresAt: Date.now() + 15_000 });
    return { ...user, role: resolved };
  } catch {
    return user.role === "admin" ? { ...user, role: "contributor" } : user;
  }
}

export async function requireAdminUser(): Promise<
  | { ok: true; user: SessionUser }
  | { ok: false; status: 401 | 403; error: string }
> {
  const user = await getCurrentUser();
  if (!user) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  if (!isAdminEmail(user.email) && user.role !== "admin") {
    return { ok: false, status: 403, error: "Forbidden" };
  }
  return { ok: true, user: { ...user, role: "admin" } };
}
