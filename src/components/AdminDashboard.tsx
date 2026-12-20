"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowBigDown,
  ArrowBigUp,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  Loader2,
  MessageSquare,
  Pencil,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  X,
} from "lucide-react";
import {
  buildFolderTree,
  type DriveAccountSection,
  type DriveFolderItem,
  type FolderTreeNode,
} from "@/lib/folder-tree";

export interface AdminResourceRow {
  id: string;
  account_name: string;
  parent_drive_id: string;
  title: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  drive_modified_at: string | null;
  created_at: string;
  folder_path: string | null;
  uploader_email: string | null;
  upvotes: number;
  downvotes: number;
  vote_score: number;
  comment_count: number;
}

export interface AdminCommentRow {
  id: string;
  body: string;
  created_at: string;
  commenter_email: string;
  resource_id: string;
  resource_title: string;
  file_name: string;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** idx).toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

interface AdminDashboardProps {
  accounts: DriveAccountSection[];
  onResourceRenamed?: (updated: {
    id: string;
    title: string;
    file_name: string;
    drive_modified_at: string;
  }) => void;
  onResourceDeleted?: (resourceId: string) => void;
  onFoldersDeleted?: (
    accountName: string,
    deletedFolderIds: string[],
    deletedResourceIds: string[]
  ) => void;
  onFoldersRestored?: (
    accountName: string,
    restoredFolders: DriveFolderItem[]
  ) => void;
  onFoldersRenamed?: (
    accountName: string,
    updatedFolders: Array<{
      drive_folder_id: string;
      name: string;
      folder_path: string;
    }>
  ) => void;
}

interface DeleteFolderTarget {
  node: FolderTreeNode;
  descendantFolderIds: string[];
  descendantResourceIds: string[];
  nestedSubfoldersCount: number;
  nestedFilesCount: number;
}

interface AdminTreeBranch {
  node: FolderTreeNode;
  directFiles: AdminResourceRow[];
  children: AdminTreeBranch[];
  totalFiles: number;
}

function buildFilteredBranches(
  nodes: FolderTreeNode[],
  filesByFolderKey: Record<string, AdminResourceRow[]>,
  query: string
): AdminTreeBranch[] {
  const branches: AdminTreeBranch[] = [];

  for (const node of nodes) {
    const folderFiles = filesByFolderKey[node.key] || [];
    const matchingFiles = query
      ? folderFiles.filter(
          (r) =>
            r.title.toLowerCase().includes(query) ||
            r.file_name.toLowerCase().includes(query) ||
            (r.folder_path || "").toLowerCase().includes(query) ||
            (r.uploader_email || "").toLowerCase().includes(query)
        )
      : folderFiles;

    const childBranches = buildFilteredBranches(
      node.children,
      filesByFolderKey,
      query
    );

    const folderMatches =
      query !== "" &&
      (node.name.toLowerCase().includes(query) ||
        node.path.toLowerCase().includes(query));

    const totalFiles =
      matchingFiles.length +
      childBranches.reduce((sum, child) => sum + child.totalFiles, 0);

    if (
      !query ||
      matchingFiles.length > 0 ||
      childBranches.length > 0 ||
      folderMatches
    ) {
      branches.push({
        node,
        directFiles: matchingFiles,
        children: childBranches,
        totalFiles,
      });
    }
  }

  return branches;
}

export default function AdminDashboard({
  accounts,
  onResourceRenamed,
  onResourceDeleted,
  onFoldersDeleted,
  onFoldersRestored,
  onFoldersRenamed,
}: AdminDashboardProps) {
  const [activeTab, setActiveTab] = useState<"recent" | "all" | "comments">("recent");
  const [recentUploads, setRecentUploads] = useState<AdminResourceRow[]>([]);
  const [allUploads, setAllUploads] = useState<AdminResourceRow[]>([]);
  const [commentsFeed, setCommentsFeed] = useState<AdminCommentRow[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [tableFilter, setTableFilter] = useState<string>("");
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());

  // Rename modal state
  const [renameTarget, setRenameTarget] = useState<AdminResourceRow | null>(null);
  const [renameValue, setRenameValue] = useState<string>("");
  const [renaming, setRenaming] = useState<boolean>(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  // Rename folder modal state
  const [renameFolderTarget, setRenameFolderTarget] =
    useState<FolderTreeNode | null>(null);
  const [renameFolderValue, setRenameFolderValue] = useState<string>("");
  const [renamingFolder, setRenamingFolder] = useState<boolean>(false);
  const [renameFolderError, setRenameFolderError] = useState<string | null>(null);

  // Delete confirmation modal state (optimistic delete, closes immediately)
  const [deleteTarget, setDeleteTarget] = useState<AdminResourceRow | null>(null);
  const [deleteFolderTarget, setDeleteFolderTarget] =
    useState<DeleteFolderTarget | null>(null);

  // Comment deletion tracking
  const [deletingCommentId, setDeletingCommentId] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/overview", { cache: "no-store" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || `Failed to load admin overview (HTTP ${res.status})`);
        return;
      }
      const data = await res.json();
      setRecentUploads(data.recentUploads || []);
      setAllUploads(data.allUploads || []);
      setCommentsFeed(data.commentsFeed || []);
    } catch {
      setError("Network error while loading admin dashboard.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const { roots: rootFolders, flatOptions: allFolderNodes } = useMemo(
    () => buildFolderTree(accounts),
    [accounts]
  );

  const normalizedFilter = tableFilter.trim().toLowerCase();

  const { filesByFolderKey, orphanMatchingFiles } = useMemo(() => {
    const knownFolderKeys = new Set(allFolderNodes.map((n) => n.key));
    const grouped: Record<string, AdminResourceRow[]> = {};
    const orphans: AdminResourceRow[] = [];

    for (const row of allUploads) {
      const key = `${row.account_name}:::${row.parent_drive_id}`;
      if (knownFolderKeys.has(key)) {
        if (!grouped[key]) grouped[key] = [];
        grouped[key].push(row);
      } else {
        const matches =
          !normalizedFilter ||
          row.title.toLowerCase().includes(normalizedFilter) ||
          row.file_name.toLowerCase().includes(normalizedFilter) ||
          (row.folder_path || "").toLowerCase().includes(normalizedFilter) ||
          (row.uploader_email || "").toLowerCase().includes(normalizedFilter);
        if (matches) {
          orphans.push(row);
        }
      }
    }

    for (const list of Object.values(grouped)) {
      list.sort((a, b) =>
        a.title.localeCompare(b.title, undefined, {
          numeric: true,
          sensitivity: "base",
        })
      );
    }
    orphans.sort((a, b) =>
      a.title.localeCompare(b.title, undefined, {
        numeric: true,
        sensitivity: "base",
      })
    );

    return { filesByFolderKey: grouped, orphanMatchingFiles: orphans };
  }, [allUploads, allFolderNodes, normalizedFilter]);

  const visibleBranches = useMemo(
    () => buildFilteredBranches(rootFolders, filesByFolderKey, normalizedFilter),
    [rootFolders, filesByFolderKey, normalizedFilter]
  );

  const allExpanded =
    allFolderNodes.length > 0 && expandedKeys.size >= allFolderNodes.length;

  function toggleFolder(key: string) {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  function handleToggleExpandAll() {
    if (expandedKeys.size > 0) {
      setExpandedKeys(new Set());
    } else {
      setExpandedKeys(new Set(allFolderNodes.map((n) => n.key)));
    }
  }

  function openDeleteFolderModal(node: FolderTreeNode) {
    const descendantFolderIds: string[] = [];
    const stack: FolderTreeNode[] = [node];
    while (stack.length > 0) {
      const curr = stack.pop()!;
      descendantFolderIds.push(curr.id);
      for (const child of curr.children) {
        stack.push(child);
      }
    }

    const folderIdSet = new Set(descendantFolderIds);
    const descendantResourceIds = allUploads
      .filter(
        (r) =>
          r.account_name === node.accountName &&
          folderIdSet.has(r.parent_drive_id)
      )
      .map((r) => r.id);

    setDeleteFolderTarget({
      node,
      descendantFolderIds,
      descendantResourceIds,
      nestedSubfoldersCount: Math.max(0, descendantFolderIds.length - 1),
      nestedFilesCount: descendantResourceIds.length,
    });
  }

  function handleDeleteFolderConfirm() {
    if (!deleteFolderTarget) return;

    const target = deleteFolderTarget;
    const folderIdSet = new Set(target.descendantFolderIds);
    const resourceIdSet = new Set(target.descendantResourceIds);

    const accountObj = accounts.find((a) => a.name === target.node.accountName);
    const removedFolders = (accountObj?.folders || []).filter((f) =>
      folderIdSet.has(f.id)
    );
    const removedRecent = recentUploads.filter((r) => resourceIdSet.has(r.id));
    const removedAll = allUploads.filter((r) => resourceIdSet.has(r.id));
    const removedComments = commentsFeed.filter((c) =>
      resourceIdSet.has(c.resource_id)
    );

    // 1. Immediately close modal and optimistically remove folder + descendants
    setDeleteFolderTarget(null);
    setError(null);
    setRecentUploads((prev) => prev.filter((r) => !resourceIdSet.has(r.id)));
    setAllUploads((prev) => prev.filter((r) => !resourceIdSet.has(r.id)));
    setCommentsFeed((prev) =>
      prev.filter((c) => !resourceIdSet.has(c.resource_id))
    );
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      for (const fid of target.descendantFolderIds) {
        next.delete(`${target.node.accountName}:::${fid}`);
      }
      return next;
    });
    onFoldersDeleted?.(
      target.node.accountName,
      target.descendantFolderIds,
      target.descendantResourceIds
    );

    // 2. Execute DELETE /api/admin/folders/[id] in background
    void (async () => {
      try {
        const params = new URLSearchParams({
          accountName: target.node.accountName,
        });
        const res = await fetch(
          `/api/admin/folders/${encodeURIComponent(target.node.id)}?${params.toString()}`,
          { method: "DELETE" }
        );
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(
            data.error || `Failed to delete folder "${target.node.name}".`
          );
        }
      } catch (err) {
        // Restore previous tree & file state on failure
        if (removedFolders.length > 0) {
          onFoldersRestored?.(target.node.accountName, removedFolders);
        }
        if (removedRecent.length > 0) {
          setRecentUploads((prev) => {
            const existingIds = new Set(prev.map((r) => r.id));
            const toRestore = removedRecent.filter((r) => !existingIds.has(r.id));
            return [...toRestore, ...prev].sort(
              (a, b) =>
                new Date(b.created_at).getTime() -
                new Date(a.created_at).getTime()
            );
          });
        }
        if (removedAll.length > 0) {
          setAllUploads((prev) => {
            const existingIds = new Set(prev.map((r) => r.id));
            const toRestore = removedAll.filter((r) => !existingIds.has(r.id));
            return [...toRestore, ...prev].sort(
              (a, b) =>
                new Date(b.created_at).getTime() -
                new Date(a.created_at).getTime()
            );
          });
        }
        if (removedComments.length > 0) {
          setCommentsFeed((prev) => {
            const existingIds = new Set(prev.map((c) => c.id));
            const toRestore = removedComments.filter(
              (c) => !existingIds.has(c.id)
            );
            return [...toRestore, ...prev].sort(
              (a, b) =>
                new Date(b.created_at).getTime() -
                new Date(a.created_at).getTime()
            );
          });
        }
        setError(
          err instanceof Error
            ? `${err.message} The folder has been restored.`
            : `Failed to delete folder "${target.node.name}". The folder has been restored.`
        );
      }
    })();
  }

  function openRenameFolderModal(node: FolderTreeNode) {
    setRenameFolderTarget(node);
    setRenameFolderValue(node.name);
    setRenameFolderError(null);
  }

  async function handleRenameFolderSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!renameFolderTarget || !renameFolderValue.trim()) return;
    setRenamingFolder(true);
    setRenameFolderError(null);

    try {
      const params = new URLSearchParams({
        accountName: renameFolderTarget.accountName,
      });
      const res = await fetch(
        `/api/admin/folders/${encodeURIComponent(renameFolderTarget.id)}?${params.toString()}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: renameFolderValue.trim() }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRenameFolderError(data.error || "Failed to rename folder.");
        return;
      }

      const updatedFolders: Array<{
        drive_folder_id: string;
        name: string;
        folder_path: string;
      }> = data.updatedFolders || [];

      const pathByFolderId = new Map(
        updatedFolders.map((f) => [f.drive_folder_id, f.folder_path])
      );

      const updateResourceFolderPaths = (list: AdminResourceRow[]) =>
        list.map((r) =>
          r.account_name === renameFolderTarget.accountName &&
          pathByFolderId.has(r.parent_drive_id)
            ? { ...r, folder_path: pathByFolderId.get(r.parent_drive_id)! }
            : r
        );

      setRecentUploads(updateResourceFolderPaths);
      setAllUploads(updateResourceFolderPaths);
      onFoldersRenamed?.(renameFolderTarget.accountName, updatedFolders);
      setRenameFolderTarget(null);
    } catch {
      setRenameFolderError("Network error while renaming folder.");
    } finally {
      setRenamingFolder(false);
    }
  }

  function openRenameModal(row: AdminResourceRow) {
    setRenameTarget(row);
    setRenameValue(row.title);
    setRenameError(null);
  }

  async function handleRenameSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!renameTarget || !renameValue.trim()) return;
    setRenaming(true);
    setRenameError(null);

    try {
      const res = await fetch(`/api/admin/resources/${renameTarget.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: renameValue.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRenameError(data.error || "Failed to rename file.");
        return;
      }

      const updated = data.resource as {
        id: string;
        title: string;
        file_name: string;
        drive_modified_at: string;
      };

      const applyRename = (list: AdminResourceRow[]) =>
        list.map((r) =>
          r.id === updated.id
            ? {
                ...r,
                title: updated.title,
                file_name: updated.file_name,
                drive_modified_at: updated.drive_modified_at,
              }
            : r
        );

      setRecentUploads(applyRename);
      setAllUploads(applyRename);
      setCommentsFeed((prev) =>
        prev.map((c) =>
          c.resource_id === updated.id
            ? { ...c, resource_title: updated.title, file_name: updated.file_name }
            : c
        )
      );
      onResourceRenamed?.(updated);
      setRenameTarget(null);
    } catch {
      setRenameError("Network error while renaming file.");
    } finally {
      setRenaming(false);
    }
  }

  function handleDeleteConfirm() {
    if (!deleteTarget) return;

    const target = deleteTarget;
    const deletedId = target.id;
    const wasInRecent = recentUploads.some((r) => r.id === deletedId);
    const wasInAll = allUploads.some((r) => r.id === deletedId);
    const removedComments = commentsFeed.filter(
      (c) => c.resource_id === deletedId
    );

    // 1. Immediately close modal and optimistically update local UI state
    setDeleteTarget(null);
    setError(null);
    setRecentUploads((prev) => prev.filter((r) => r.id !== deletedId));
    setAllUploads((prev) => prev.filter((r) => r.id !== deletedId));
    setCommentsFeed((prev) => prev.filter((c) => c.resource_id !== deletedId));

    // 2. Execute DELETE in background without blocking the UI or refetching
    void (async () => {
      try {
        const res = await fetch(`/api/admin/resources/${deletedId}`, {
          method: "DELETE",
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || `Failed to delete "${target.title}".`);
        }
        onResourceDeleted?.(deletedId);
      } catch (err) {
        // Restore only the failed item & its comments back into UI state
        if (wasInRecent) {
          setRecentUploads((prev) =>
            prev.some((r) => r.id === deletedId)
              ? prev
              : [target, ...prev].sort(
                  (a, b) =>
                    new Date(b.created_at).getTime() -
                    new Date(a.created_at).getTime()
                )
          );
        }
        if (wasInAll) {
          setAllUploads((prev) =>
            prev.some((r) => r.id === deletedId)
              ? prev
              : [target, ...prev].sort(
                  (a, b) =>
                    new Date(b.created_at).getTime() -
                    new Date(a.created_at).getTime()
                )
          );
        }
        if (removedComments.length > 0) {
          setCommentsFeed((prev) => {
            const existingIds = new Set(prev.map((c) => c.id));
            const toRestore = removedComments.filter(
              (c) => !existingIds.has(c.id)
            );
            return [...toRestore, ...prev].sort(
              (a, b) =>
                new Date(b.created_at).getTime() -
                new Date(a.created_at).getTime()
            );
          });
        }
        setError(
          err instanceof Error
            ? `${err.message} The file has been restored.`
            : `Failed to delete "${target.title}". The file has been restored.`
        );
      }
    })();
  }

  async function handleDeleteComment(comment: AdminCommentRow) {
    setDeletingCommentId(comment.id);
    try {
      const res = await fetch(`/api/admin/comments/${comment.id}`, {
        method: "DELETE",
      });
      if (!res.ok) return;

      setCommentsFeed((prev) => prev.filter((c) => c.id !== comment.id));
      const decrementCount = (list: AdminResourceRow[]) =>
        list.map((r) =>
          r.id === comment.resource_id
            ? { ...r, comment_count: Math.max(0, r.comment_count - 1) }
            : r
        );
      setRecentUploads(decrementCount);
      setAllUploads(decrementCount);
    } finally {
      setDeletingCommentId(null);
    }
  }

  function renderAdminFileRow(row: AdminResourceRow, showFolderPath = false) {
    return (
      <div
        key={row.id}
        className="flex flex-col gap-2.5 rounded-xl border border-slate-200 bg-white p-3 shadow-sm transition hover:border-slate-300 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <FileText className="h-4 w-4 shrink-0 text-emerald-600" />
            <span className="truncate text-sm font-semibold text-slate-900">
              {row.title}
            </span>
            <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
              {formatBytes(row.size_bytes)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
            <span className="truncate">{row.file_name}</span>
            {showFolderPath && row.folder_path && <span>• {row.folder_path}</span>}
            <span>
              {row.uploader_email
                ? `Uploaded by: ${row.uploader_email}`
                : "Synced from Drive"}
            </span>
            <span className="inline-flex items-center gap-0.5 font-semibold text-emerald-700">
              <ArrowBigUp className="h-3.5 w-3.5" />
              {row.upvotes}
            </span>
            <span className="inline-flex items-center gap-0.5 font-semibold text-red-600">
              <ArrowBigDown className="h-3.5 w-3.5" />
              {row.downvotes}
            </span>
            <span className="inline-flex items-center gap-1">
              <MessageSquare className="h-3 w-3" />
              {row.comment_count}
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => openRenameModal(row)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
          >
            <Pencil className="h-3.5 w-3.5" />
            <span>Rename</span>
          </button>
          <button
            type="button"
            onClick={() => setDeleteTarget(row)}
            className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Delete</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <section className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
            <Shield className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900">Admin Dashboard</h1>
            <p className="text-xs text-slate-500">
              {allUploads.length} active file{allUploads.length === 1 ? "" : "s"} •{" "}
              {commentsFeed.length} recent comment{commentsFeed.length === 1 ? "" : "s"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadOverview}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>

          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
            <button
              type="button"
              onClick={() => setActiveTab("recent")}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === "recent"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Recent Uploads
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("all")}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === "all"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              All Uploads
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("comments")}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === "comments"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Comments Feed
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
            className="rounded-lg p-1 text-red-600 hover:bg-red-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white py-14 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
          <span>Loading moderation data...</span>
        </div>
      ) : activeTab === "recent" ? (
        <div className="space-y-3">
          {recentUploads.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
              No uploaded files found.
            </div>
          ) : (
            recentUploads.map((row) => (
              <article
                key={row.id}
                className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <FileText className="h-4 w-4 shrink-0 text-emerald-600" />
                    <h2 className="truncate text-sm sm:text-base font-semibold text-slate-900">
                      {row.title}
                    </h2>
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                      {formatBytes(row.size_bytes)}
                    </span>
                  </div>

                  <p className="truncate text-xs text-slate-500">
                    {row.file_name}
                    {row.folder_path ? ` • ${row.folder_path}` : ""}
                  </p>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                    <span>
                      {row.uploader_email
                        ? `Uploaded by: ${row.uploader_email}`
                        : "Synced from Drive"}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5" />
                      {formatDateTime(row.created_at)}
                    </span>
                    <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                      <ArrowBigUp className="h-4 w-4" />
                      {row.upvotes}
                    </span>
                    <span className="inline-flex items-center gap-1 text-red-600 font-medium">
                      <ArrowBigDown className="h-4 w-4" />
                      {row.downvotes}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <MessageSquare className="h-3.5 w-3.5" />
                      {row.comment_count}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <a
                    href={`/api/resources/${row.id}/download?inline=1`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Preview</span>
                  </a>
                  <a
                    href={`/api/resources/${row.id}/download`}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => openRenameModal(row)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span>Rename</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(row)}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Delete</span>
                  </button>
                </div>
              </article>
            ))
          )}
        </div>
      ) : activeTab === "all" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[240px] max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={tableFilter}
                onChange={(e) => setTableFilter(e.target.value)}
                placeholder="Filter by title, folder, or uploader email..."
                className="w-full rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm focus:border-emerald-600 focus:outline-none"
              />
            </div>

            {!normalizedFilter && allFolderNodes.length > 0 && (
              <button
                type="button"
                onClick={handleToggleExpandAll}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50"
              >
                {expandedKeys.size > 0 || allExpanded ? "Collapse all" : "Expand all"}
              </button>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4 shadow-sm">
            {visibleBranches.length === 0 && orphanMatchingFiles.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-500">
                {normalizedFilter
                  ? `No files or folders matched "${tableFilter.trim()}".`
                  : "No folders or files synced yet."}
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {visibleBranches.map((branch) => {
                  const renderAdminBranch = (
                    b: AdminTreeBranch,
                    depth = 0
                  ): React.ReactNode => {
                    const isExpanded =
                      normalizedFilter !== "" || expandedKeys.has(b.node.key);
                    const hasContent =
                      b.children.length > 0 || b.directFiles.length > 0;
                    const isSubfolder =
                      depth > 0 &&
                      b.node.parentId !== null &&
                      b.node.id !== b.node.rootFolderId;

                    return (
                      <div key={b.node.key} className="select-none">
                        <div
                          className={`group flex w-full items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 transition ${
                            isExpanded
                              ? "bg-emerald-50/70 text-slate-900"
                              : "text-slate-800 hover:bg-slate-100/80"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              if (!normalizedFilter) toggleFolder(b.node.key);
                            }}
                            aria-expanded={isExpanded}
                            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-4 w-4 shrink-0 text-slate-500 transition-transform" />
                            ) : (
                              <ChevronRight className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-hover:text-slate-600" />
                            )}
                            {isExpanded ? (
                              <FolderOpen className="h-5 w-5 shrink-0 text-amber-500" />
                            ) : (
                              <Folder className="h-5 w-5 shrink-0 text-amber-500" />
                            )}
                            <span className="truncate text-sm sm:text-[15px] font-semibold">
                              {b.node.name}
                            </span>
                          </button>

                          <div className="flex shrink-0 items-center gap-1.5 text-xs text-slate-400">
                            {b.children.length > 0 && (
                              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">
                                {b.children.length} folder
                                {b.children.length === 1 ? "" : "s"}
                              </span>
                            )}
                            <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                              {b.totalFiles} file{b.totalFiles === 1 ? "" : "s"}
                            </span>
                            {isSubfolder && (
                              <>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openRenameFolderModal(b.node);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-100"
                                >
                                  <Pencil className="h-3 w-3" />
                                  <span>Rename</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openDeleteFolderModal(b.node);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-700 transition hover:bg-red-100"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  <span>Delete Folder</span>
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        {isExpanded && (
                          <div
                            className={`mt-1 ml-4 border-l border-slate-200 pl-4 space-y-1.5 pb-1 ${
                              depth === 0 ? "mb-2" : ""
                            }`}
                          >
                            {b.children.map((child) =>
                              renderAdminBranch(child, depth + 1)
                            )}

                            {b.directFiles.map((row) => renderAdminFileRow(row, false))}

                            {!hasContent && (
                              <p className="px-3 py-2 text-xs text-slate-400 italic">
                                This folder is empty.
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  };

                  return (
                    <div
                      key={branch.node.key}
                      className="py-1 first:pt-0 last:pb-0"
                    >
                      {renderAdminBranch(branch, 0)}
                    </div>
                  );
                })}

                {orphanMatchingFiles.length > 0 && (
                  <div className="pt-3 space-y-2">
                    <p className="px-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Other Files
                    </p>
                    {orphanMatchingFiles.map((row) =>
                      renderAdminFileRow(row, true)
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {commentsFeed.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
              No comments posted yet.
            </div>
          ) : (
            commentsFeed.map((c) => (
              <article
                key={c.id}
                className="flex items-start justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    <span className="font-semibold text-slate-900">
                      {c.commenter_email}
                    </span>
                    <span className="text-slate-400">
                      {formatDateTime(c.created_at)}
                    </span>
                    <span className="truncate rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                      {c.file_name}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap text-sm text-slate-700">
                    {c.body}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => handleDeleteComment(c)}
                  disabled={deletingCommentId === c.id}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>
                    {deletingCommentId === c.id ? "Deleting..." : "Delete Comment"}
                  </span>
                </button>
              </article>
            ))
          )}
        </div>
      )}

      {/* Rename Modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Rename File</h2>
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleRenameSubmit} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  New Display Title / Name
                </label>
                <input
                  type="text"
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  maxLength={200}
                  required
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Updates the file name in both Google Drive and Supabase while preserving its original file extension.
                </p>
              </div>

              {renameError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                  {renameError}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRenameTarget(null)}
                  className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={renaming || !renameValue.trim()}
                  className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {renaming ? "Saving..." : "Save Rename"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Rename Folder Modal */}
      {renameFolderTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Rename Folder</h2>
              <button
                type="button"
                onClick={() => setRenameFolderTarget(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleRenameFolderSubmit} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  New Folder Name
                </label>
                <input
                  type="text"
                  value={renameFolderValue}
                  onChange={(e) => setRenameFolderValue(e.target.value)}
                  maxLength={200}
                  required
                  autoFocus
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Updates the folder name in Google Drive and rewrites nested folder paths in Supabase.
                </p>
              </div>

              {renameFolderError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                  {renameFolderError}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRenameFolderTarget(null)}
                  className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={renamingFolder || !renameFolderValue.trim()}
                  className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {renamingFolder ? "Saving..." : "Save Rename"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Delete File</h2>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="mt-3 text-sm text-slate-600">
              Are you sure you want to delete{" "}
              <span className="font-semibold text-slate-900">
                {deleteTarget.title}
              </span>{" "}
              ({deleteTarget.file_name})?
            </p>
            <p className="mt-2 text-xs text-slate-500">
              This will move the file to Google Drive Trash and permanently remove it
              along with its votes and comments from Supabase.
            </p>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteConfirm}
                className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
              >
                Confirm Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Folder Confirmation Modal */}
      {deleteFolderTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Delete Folder</h2>
              <button
                type="button"
                onClick={() => setDeleteFolderTarget(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="mt-3 text-sm text-slate-600">
              Are you sure you want to delete the folder{" "}
              <span className="font-semibold text-slate-900">
                {deleteFolderTarget.node.name}
              </span>
              ?
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Path: {deleteFolderTarget.node.path}
            </p>

            <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 space-y-1">
              <p className="font-semibold">
                This will permanently remove:
              </p>
              <ul className="list-disc pl-4 space-y-0.5">
                <li>
                  {deleteFolderTarget.nestedSubfoldersCount} nested subfolder
                  {deleteFolderTarget.nestedSubfoldersCount === 1 ? "" : "s"} (plus{" "}
                  {deleteFolderTarget.node.name})
                </li>
                <li>
                  {deleteFolderTarget.nestedFilesCount} file
                  {deleteFolderTarget.nestedFilesCount === 1 ? "" : "s"} (along with
                  their votes and comments)
                </li>
              </ul>
            </div>

            <p className="mt-2.5 text-xs text-slate-500">
              The folder and all nested contents will be moved to Google Drive Trash
              and removed from Supabase.
            </p>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteFolderTarget(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteFolderConfirm}
                className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
              >
                Confirm Delete Folder
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
