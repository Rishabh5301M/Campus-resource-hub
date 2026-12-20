import { redirect } from "next/navigation";
import { BookOpen, FolderSync, Search, ShieldCheck } from "lucide-react";
import { getCurrentUser } from "@/lib/auth";
import { getEnv } from "@/lib/env";

export const dynamic = "force-dynamic";

interface LoginPageProps {
  searchParams: Promise<{ error?: string }>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const user = await getCurrentUser();
  if (user) {
    redirect("/");
  }

  const { error } = await searchParams;
  const { appName, instituteName, allowedEmailDomains, allowAnyEmailDomain } =
    getEnv();

  const isGenericInstitute =
    !instituteName ||
    ["campus", "your institute"].includes(instituteName.trim().toLowerCase());
  const domainDisplay = allowedEmailDomains.map((d) => `@${d}`).join(", ");

  let errorBanner: string | null = null;
  if (error === "unauthorized_domain") {
    errorBanner = allowAnyEmailDomain
      ? "Your Google account could not be authorized."
      : `Only ${domainDisplay} email ID is accepted`;
  } else if (error === "cancelled") {
    errorBanner = "Google sign-in was cancelled. Please try again.";
  } else if (error === "invalid_state" || error === "auth_failed") {
    errorBanner = "Authentication could not be verified. Please sign in again.";
  }

  return (
    <main className="min-h-screen grid lg:grid-cols-2 bg-white">
      {/* Left side: Branding */}
      <section className="relative flex flex-col justify-between bg-gradient-to-br from-[#0c2419] via-[#113825] to-[#165134] text-white p-8 sm:p-12 lg:p-16">
        <div>
          <div className="inline-flex items-center gap-2.5 rounded-full bg-white/10 px-3.5 py-1.5 text-sm font-medium text-emerald-200 border border-white/15">
            <BookOpen className="h-4 w-4" />
            <span>
              {isGenericInstitute
                ? "Student Academic Archive"
                : `${instituteName} Student Archive`}
            </span>
          </div>

          <h1 className="mt-8 text-3xl sm:text-4xl lg:text-5xl font-bold tracking-tight leading-tight">
            {appName}
          </h1>
          <p className="mt-4 max-w-md text-base sm:text-lg text-emerald-100/85 leading-relaxed">
            {isGenericInstitute
              ? "Browse lecture notes, previous year question papers, lab manuals, and study guides shared across branches and semesters."
              : `Browse lecture notes, previous year question papers, lab manuals, and study guides shared across ${instituteName} branches and semesters.`}
          </p>
        </div>

        <div className="mt-12 grid gap-5 max-w-md">
          <div className="flex items-start gap-3.5">
            <div className="mt-0.5 rounded-lg bg-emerald-500/20 p-2 text-emerald-300">
              <FolderSync className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-semibold text-white">Structured Drive Archives</h2>
              <p className="text-sm text-emerald-100/75">
                Organized by nested course folders synced directly from Google Drive.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3.5">
            <div className="mt-0.5 rounded-lg bg-emerald-500/20 p-2 text-emerald-300">
              <Search className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-semibold text-white">Fast Folder &amp; File Search</h2>
              <p className="text-sm text-emerald-100/75">
                Find notes by subject, semester, folder path, or file title in milliseconds.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3.5">
            <div className="mt-0.5 rounded-lg bg-emerald-500/20 p-2 text-emerald-300">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-semibold text-white">Privacy-First Student Sign-In</h2>
              <p className="text-sm text-emerald-100/75">
                Requests only basic identity profile scopes — never your Google Drive access.
              </p>
            </div>
          </div>
        </div>

        <p className="mt-12 text-xs text-emerald-200/70">
          {allowAnyEmailDomain
            ? "Open to students, faculty, and contributors."
            : `Restricted to verified ${domainDisplay} accounts and approved faculty/guests.`}
        </p>
      </section>

      {/* Right side: Sign in with Google */}
      <section className="flex items-center justify-center p-6 sm:p-12 bg-slate-50">
        <div className="w-full max-w-md rounded-2xl bg-white p-8 shadow-sm border border-slate-200">
          <div className="mb-6">
            <h2 className="text-2xl font-bold text-slate-900">Sign in to continue</h2>
            <p className="mt-1.5 text-sm text-slate-600">
              {allowAnyEmailDomain ? (
                "Sign in with your Google account to browse and share study resources."
              ) : (
                <>
                  Use your official{" "}
                  <span className="font-medium text-slate-800">{domainDisplay}</span>{" "}
                  Google account.
                </>
              )}
            </p>
          </div>

          {errorBanner && (
            <div
              role="alert"
              className="mb-6 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800 flex items-center gap-2.5"
            >
              <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-red-600" />
              <span>{errorBanner}</span>
            </div>
          )}

          <a
            href="/api/auth/login"
            className="flex w-full items-center justify-center gap-3 rounded-xl border border-slate-300 bg-white px-5 py-3.5 text-sm font-semibold text-slate-800 shadow-sm transition hover:bg-slate-50 hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600 focus:ring-offset-2"
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
              />
              <path
                fill="#FBBC05"
                d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
              />
              <path
                fill="#EA4335"
                d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
              />
            </svg>
            <span>Sign in with Google</span>
          </a>

          <p className="mt-6 text-center text-xs text-slate-500 leading-relaxed">
            {allowAnyEmailDomain
              ? "Open to students, faculty, and contributors."
              : `Personal accounts outside ${domainDisplay} are rejected unless explicitly approved as admin, faculty, or guest access.`}
          </p>
        </div>
      </section>
    </main>
  );
}
