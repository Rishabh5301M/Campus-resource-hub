import Link from "next/link";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/rbac";
import { getEnv } from "@/lib/env";
import AdminHealthClient from "@/components/AdminHealthClient";

export const dynamic = "force-dynamic";

export default async function AdminHealthPage() {
  const auth = await requireRole("admin");
  if (!auth.ok) {
    if (auth.status === 401) {
      redirect("/login");
    }
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm space-y-3">
          <h1 className="text-lg font-bold text-slate-900">403 — Forbidden</h1>
          <p className="text-sm text-slate-600">
            Admin access is required to view System Health diagnostics.
          </p>
          <Link
            href="/"
            className="inline-flex rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
          >
            Back to Home
          </Link>
        </div>
      </main>
    );
  }

  const { appName } = getEnv();
  return <AdminHealthClient appName={appName} />;
}
