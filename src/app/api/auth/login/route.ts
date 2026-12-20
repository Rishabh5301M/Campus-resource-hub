import { NextResponse } from "next/server";
import {
  buildStudentSignInUrl,
  OAUTH_NONCE_COOKIE_NAME,
  OAUTH_STATE_COOKIE_NAME,
} from "@/lib/auth";

export async function GET() {
  const { url, state, nonce } = buildStudentSignInUrl();
  const response = NextResponse.redirect(url);
  const isProd = process.env.NODE_ENV === "production";

  response.cookies.set(OAUTH_STATE_COOKIE_NAME, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: isProd,
    path: "/",
    maxAge: 600,
  });

  response.cookies.set(OAUTH_NONCE_COOKIE_NAME, nonce, {
    httpOnly: true,
    sameSite: "lax",
    secure: isProd,
    path: "/",
    maxAge: 600,
  });

  return response;
}
