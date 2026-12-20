"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Folder,
  Loader2,
  MessageSquarePlus,
  Plus,
  Trash2,
  Upload,
} from "lucide-react";

export interface FolderOptionItem {
  key: string;
  id: string;
  path: string;
  accountName: string;
}

export interface NoteRequestItem {
  id: string;
  target_folder_id: string | null;
  target_folder_path: string | null;
  title: string;
  details: string;
  status: "open" | "fulfilled";
  created_at: string;
  requester_email: string;
  fulfilled_resource_id: string | null;
  fulfilled_at: string | null;
  fulfiller_email: string | null;
  fulfilled_title: string | null;
  fulfilled_file_name: string | null;
  fulfilled_folder_path: string | null;
  fulfilled_size_bytes: number | null;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

interface RequestsViewProps {
  isAdmin: boolean;
  folderOptions: FolderOptionItem[];
  prefillTitle?: string;
  openCreateNonce?: number;
  refreshNonce?: number;
  onOpenCountChange: (count: number) => void;
  onFulfillRequest: (req: NoteRequestItem) => void;
}

export default function RequestsView({
  isAdmin,
  folderOptions,
  prefillTitle = "",
  openCreateNonce = 0,
  refreshNonce = 0,
  onOpenCountChange,
  onFulfillRequest,
}: RequestsViewProps) {
  const [requests, setRequests] = useState<NoteRequestItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "open" | "fulfilled">("all");

  // Create request form state
  const [showForm, setShowForm] = useState<boolean>(false);
  const [selectedFolderKey, setSelectedFolderKey] = useState<string>("");
  const [title, setTitle] = useState<string>("");
  const [details, setDetails] = useState<string>("");
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadRequests = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/requests", { cache: "no-store" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || `Failed to load requests (HTTP ${res.status})`);
        return;
      }
      const data = await res.json();
      setRequests(data.requests || []);
      if (typeof data.openCount === "number") {
        onOpenCountChange(data.openCount);
      }
    } catch {
      setError("Network error while loading requests.");
    } finally {
      setLoading(false);
    }
  }, [onOpenCountChange]);

  useEffect(() => {
    loadRequests();
  }, [loadRequests, refreshNonce]);

  useEffect(() => {
    if (openCreateNonce > 0) {
      setShowForm(true);
      if (prefillTitle) {
        setTitle(prefillTitle);
      }
    }
  }, [openCreateNonce, prefillTitle]);

  const openRequestsCount = useMemo(
    () => requests.filter((r) => r.status === "open").length,
    [requests]
  );

  const fulfilledRequestsCount = useMemo(
    () => requests.filter((r) => r.status === "fulfilled").length,
    [requests]
  );

  const visibleRequests = useMemo(() => {
    if (filter === "open") return requests.filter((r) => r.status === "open");
    if (filter === "fulfilled") {
      return requests.filter((r) => r.status === "fulfilled");
    }
    return requests;
  }, [requests, filter]);

  async function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitError(null);
    if (!title.trim()) {
      setSubmitError("Please enter the topic or notes title you need.");
      return;
    }

    const chosenFolder = folderOptions.find((f) => f.key === selectedFolderKey);

    setSubmitting(true);
    try {
      const res = await fetch("/api/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          details: details.trim(),
          targetFolderId: chosenFolder?.id || null,
          targetFolderPath: chosenFolder?.path || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSubmitError(data.error || "Failed to submit request.");
        return;
      }

      setRequests((prev) => [data.request, ...prev]);
      if (typeof data.openCount === "number") {
        onOpenCountChange(data.openCount);
      }
      setTitle("");
      setDetails("");
      setSelectedFolderKey("");
      setShowForm(false);
      setFilter("all");
    } catch {
      setSubmitError("Network error while creating request.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteRequest(reqId: string) {
    setDeletingId(reqId);
    try {
      const res = await fetch(`/api/requests/${reqId}`, { method: "DELETE" });
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      setRequests((prev) => prev.filter((r) => r.id !== reqId));
      if (typeof data.openCount === "number") {
        onOpenCountChange(data.openCount);
      }
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <section className="space-y-5">
      {/* Header & Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
            <MessageSquarePlus className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900">Note Requests</h1>
            <p className="text-xs text-slate-500">
              {openRequestsCount} open • {fulfilledRequestsCount} fulfilled
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
            <button
              type="button"
              onClick={() => setFilter("all")}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                filter === "all"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              All ({requests.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter("open")}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                filter === "open"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Open ({openRequestsCount})
            </button>
            <button
              type="button"
              onClick={() => setFilter("fulfilled")}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                filter === "fulfilled"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Fulfilled ({fulfilledRequestsCount})
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-700"
          >
            <Plus className="h-4 w-4" />
            <span>{showForm ? "Hide Form" : "Request Notes"}</span>
          </button>
        </div>
      </div>

      {/* New Request Form */}
      {showForm && (
        <form
          onSubmit={handleCreateSubmit}
          className="rounded-2xl border border-emerald-200 bg-white p-5 shadow-sm space-y-4"
        >
          <h2 className="text-sm font-bold text-slate-900">
            Request Missing Notes
          </h2>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Title / Topic Needed
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Physics Unit 3 Diffraction Handwritten Notes"
                maxLength={200}
                required
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Subject / Folder (optional)
              </label>
              <select
                value={selectedFolderKey}
                onChange={(e) => setSelectedFolderKey(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
              >
                <option value="">Any / General</option>
                {folderOptions.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.path}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700">
              Details (optional)
            </label>
            <textarea
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              placeholder="Specify exam/semester, professor name, or chapters needed..."
              rows={2}
              maxLength={1000}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
            />
          </div>

          {submitError && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {submitError}
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !title.trim()}
              className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {submitting ? "Submitting..." : "Post Request"}
            </button>
          </div>
        </form>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      {/* Request Cards */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white py-12 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
          <span>Loading requests...</span>
        </div>
      ) : visibleRequests.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <MessageSquarePlus className="mx-auto h-8 w-8 text-slate-300" />
          <p className="mt-2 text-sm font-medium text-slate-700">
            No {filter === "all" ? "" : `${filter} `}note requests yet.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Need notes or PYQs that aren&apos;t in the archive? Post a request above.
          </p>
        </div>
      ) : (
        <div className="grid gap-3">
          {visibleRequests.map((req) => {
            const fulfilledLocation = req.fulfilled_file_name
              ? req.fulfilled_folder_path
                ? `${req.fulfilled_folder_path} / ${req.fulfilled_file_name}`
                : req.fulfilled_file_name
              : null;

            return (
              <article
                key={req.id}
                className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {req.status === "open" ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
                          <Clock className="h-3 w-3" />
                          Open
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                          <CheckCircle2 className="h-3 w-3" />
                          Fulfilled
                        </span>
                      )}

                      <h3 className="text-sm sm:text-base font-semibold text-slate-900">
                        {req.title}
                      </h3>
                    </div>

                    {req.target_folder_path && (
                      <p className="inline-flex items-center gap-1 text-xs text-slate-600">
                        <Folder className="h-3.5 w-3.5 text-amber-500" />
                        <span>{req.target_folder_path}</span>
                      </p>
                    )}

                    {req.details && (
                      <p className="text-sm text-slate-700 whitespace-pre-wrap">
                        {req.details}
                      </p>
                    )}

                    <p className="text-xs text-slate-500">
                      Requested by: {req.requester_email} •{" "}
                      {formatDateTime(req.created_at)}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {req.status === "open" && (
                      <button
                        type="button"
                        onClick={() => onFulfillRequest(req)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-700"
                      >
                        <Upload className="h-3.5 w-3.5" />
                        <span>Fulfill / Upload Notes</span>
                      </button>
                    )}

                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => handleDeleteRequest(req.id)}
                        disabled={deletingId === req.id}
                        title="Delete request"
                        className="inline-flex items-center gap-1 rounded-xl border border-red-200 bg-red-50 px-2.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>
                          {deletingId === req.id ? "Deleting..." : "Delete"}
                        </span>
                      </button>
                    )}
                  </div>
                </div>

                {req.status === "fulfilled" && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-xs font-semibold text-emerald-900 truncate">
                        {fulfilledLocation
                          ? `Uploaded at: ${fulfilledLocation}`
                          : "Fulfilled (file removed)"}
                      </p>
                      <p className="text-[11px] text-emerald-800">
                        {req.fulfiller_email
                          ? `Fulfilled by: ${req.fulfiller_email}`
                          : "Fulfilled"}
                        {req.fulfilled_at
                          ? ` • ${formatDateTime(req.fulfilled_at)}`
                          : ""}
                      </p>
                    </div>

                    {req.fulfilled_resource_id && fulfilledLocation && (
                      <div className="flex items-center gap-2 shrink-0">
                        <a
                          href={`/api/resources/${req.fulfilled_resource_id}/download?inline=1`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          <span>Preview</span>
                        </a>
                        <a
                          href={`/api/resources/${req.fulfilled_resource_id}/download`}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>Download</span>
                        </a>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
