import { NextRequest, NextResponse } from "next/server";
import {
  NonCollegeEmailError,
  OAUTH_NONCE_COOKIE_NAME,
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  signSessionToken,
  verifyStudentGoogleCallback,
} from "@/lib/auth";
import { getEnv } from "@/lib/env";

function clearOAuthCookies(res: NextResponse) {
  res.cookies.delete(OAUTH_STATE_COOKIE_NAME);
  res.cookies.delete(OAUTH_NONCE_COOKIE_NAME);
}

export async function GET(request: NextRequest) {
  const { appUrl } = getEnv();
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const oauthError = searchParams.get("error");

  if (oauthError) {
    const res = NextResponse.redirect(`${appUrl}/login?error=cancelled`);
    clearOAuthCookies(res);
    return res;
  }

  const expectedState = request.cookies.get(OAUTH_STATE_COOKIE_NAME)?.value;
  const expectedNonce = request.cookies.get(OAUTH_NONCE_COOKIE_NAME)?.value;

  if (!code || !state || !expectedState || state !== expectedState) {
    const res = NextResponse.redirect(`${appUrl}/login?error=invalid_state`);
    clearOAuthCookies(res);
    return res;
  }

  try {
    const user = await verifyStudentGoogleCallback({
      code,
      expectedNonce,
    });
    const sessionToken = await signSessionToken(user);

    const res = NextResponse.redirect(`${appUrl}/`);
    clearOAuthCookies(res);
    res.cookies.set(SESSION_COOKIE_NAME, sessionToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
    });
    return res;
  } catch (err) {
    if (err instanceof NonCollegeEmailError) {
      const res = NextResponse.redirect(`${appUrl}/login?error=unauthorized_domain`);
      clearOAuthCookies(res);
      res.cookies.delete(SESSION_COOKIE_NAME);
      return res;
    }

    console.error("[AUTH CALLBACK ERROR]", err);
    const res = NextResponse.redirect(`${appUrl}/login?error=auth_failed`);
    clearOAuthCookies(res);
    return res;
  }
}
