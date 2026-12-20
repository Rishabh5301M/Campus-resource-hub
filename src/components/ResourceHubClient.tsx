"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowBigDown,
  ArrowBigUp,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  FileText,
  Filter,
  Flag,
  Flame,
  Folder,
  FolderOpen,
  Layers,
  Loader2,
  LogOut,
  MessageSquare,
  MessageSquarePlus,
  Search,
  Send,
  Shield,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import AdminDashboard from "./AdminDashboard";
import RequestsView, { type NoteRequestItem } from "./RequestsView";
import UploadModal, { type UploadedResourceDTO } from "./UploadModal";
import {
  buildFolderTree,
  type DriveAccountSection,
  type DriveFolderItem,
  type FolderTreeNode,
} from "@/lib/folder-tree";

interface UserInfo {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  role: string;
}

interface ResourceItem {
  id: string;
  account_name: string;
  drive_file_id: string;
  root_folder_id: string;
  parent_drive_id: string;
  title: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  web_view_link: string | null;
  drive_modified_at: string | null;
  created_at: string;
  folder_path: string | null;
  uploaded_by_email: string | null;
  subject_code?: string | null;
  semester?: string | null;
  resource_type?: string | null;
  exam_type?: string | null;
  academic_year?: string | null;
  tags?: string[];
  download_count?: number;
  snippet?: string | null;
  vote_score: number;
  user_vote: number;
  comment_count: number;
}

interface SearchFacets {
  semesters: string[];
  subjectCodes: string[];
  resourceTypes: string[];
  examTypes: string[];
  academicYears: string[];
}

interface FilterSelection {
  semester: string | null;
  subjectCode: string | null;
  resourceType: string | null;
  examType: string | null;
  academicYear: string | null;
}

function HighlightedSnippet({ text }: { text: string }) {
  const parts = text.split(/(<mark>.*?<\/mark>)/gi);
  return (
    <p className="mt-1.5 rounded-lg border border-amber-200/70 bg-amber-50/50 px-2.5 py-1.5 text-xs text-slate-700 leading-relaxed">
      {parts.map((part, idx) => {
        if (part.toLowerCase().startsWith("<mark>") && part.toLowerCase().endsWith("</mark>")) {
          return (
            <mark
              key={idx}
              className="rounded bg-amber-200/90 px-0.5 font-semibold text-slate-900"
            >
              {part.slice(6, -7)}
            </mark>
          );
        }
        return <React.Fragment key={idx}>{part}</React.Fragment>;
      })}
    </p>
  );
}

interface CommentItem {
  id: string;
  body: string;
  created_at: string;
  author_email: string;
  author_avatar: string | null;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** idx).toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

interface ResourceCardProps {
  resource: ResourceItem;
  showFolderPath?: boolean;
  onVote: (resource: ResourceItem, value: 1 | -1) => void;
  onOpenComments: (resource: ResourceItem) => void;
}

function ResourceCard({
  resource,
  showFolderPath = false,
  onVote,
  onOpenComments,
}: ResourceCardProps) {
  return (
    <article className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm transition hover:border-slate-300 hover:shadow">
      {/* Vote column */}
      <div className="flex flex-col items-center rounded-lg border border-slate-200 bg-slate-50 px-1.5 py-1">
        <button
          type="button"
          onClick={() => onVote(resource, 1)}
          aria-label="Upvote"
          className={`rounded p-0.5 transition ${
            resource.user_vote === 1
              ? "text-emerald-600"
              : "text-slate-400 hover:text-slate-700"
          }`}
        >
          <ArrowBigUp className="h-5 w-5" />
        </button>
        <span className="text-xs font-bold text-slate-800">
          {resource.vote_score}
        </span>
        <button
          type="button"
          onClick={() => onVote(resource, -1)}
          aria-label="Downvote"
          className={`rounded p-0.5 transition ${
            resource.user_vote === -1
              ? "text-red-600"
              : "text-slate-400 hover:text-slate-700"
          }`}
        >
          <ArrowBigDown className="h-5 w-5" />
        </button>
      </div>

      {/* File details */}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <FileText className="h-4 w-4 shrink-0 text-emerald-600" />
          <h3 className="truncate text-sm sm:text-base font-semibold text-slate-900">
            {resource.title}
          </h3>
          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
            {formatBytes(resource.size_bytes)}
          </span>
        </div>

        <p className="mt-1 truncate text-xs text-slate-500">
          <span>{resource.file_name}</span>
          {showFolderPath && resource.folder_path ? (
            <span> • {resource.folder_path}</span>
          ) : null}
          {resource.uploaded_by_email ? (
            <span> • Shared by: {resource.uploaded_by_email}</span>
          ) : null}
        </p>

        {(resource.subject_code ||
          resource.semester ||
          (resource.resource_type && resource.resource_type !== "other") ||
          resource.exam_type ||
          resource.academic_year) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {resource.subject_code && (
              <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                {resource.subject_code}
              </span>
            )}
            {resource.semester && (
              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                {resource.semester}
              </span>
            )}
            {resource.resource_type && resource.resource_type !== "other" && (
              <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 uppercase">
                {resource.resource_type}
              </span>
            )}
            {resource.exam_type && (
              <span className="rounded-md bg-purple-50 px-2 py-0.5 text-[11px] font-medium text-purple-700">
                {resource.exam_type}
              </span>
            )}
            {resource.academic_year && (
              <span className="rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                {resource.academic_year}
              </span>
            )}
          </div>
        )}

        {resource.snippet && <HighlightedSnippet text={resource.snippet} />}

        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <a
            href={`/api/resources/${resource.id}/download`}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download</span>
          </a>

          <a
            href={`/api/resources/${resource.id}/download?inline=1`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>Preview</span>
          </a>

          <button
            type="button"
            onClick={() => onOpenComments(resource)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span>Comments ({resource.comment_count})</span>
          </button>
        </div>
      </div>
    </article>
  );
}

export default function ResourceHubClient({
  user,
  appName = "Campus Resource Hub",
  initialAccounts,
  initialMaxUploadSizeMb = 25,
  initialOpenRequestsCount = 0,
}: {
  user: UserInfo;
  appName?: string;
  initialAccounts?: DriveAccountSection[];
  initialMaxUploadSizeMb?: number;
  initialOpenRequestsCount?: number;
}) {
  const hasInitialAccounts = Boolean(initialAccounts && initialAccounts.length > 0);
  const [accounts, setAccounts] = useState<DriveAccountSection[]>(
    initialAccounts || []
  );
  const [loadingAccounts, setLoadingAccounts] = useState<boolean>(!hasInitialAccounts);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [maxUploadSizeMb, setMaxUploadSizeMb] = useState<number>(
    initialMaxUploadSizeMb
  );

  const isAdmin = user.role === "admin";
  const isModeratorOrAdmin =
    user.role === "admin" || user.role === "moderator";
  const canContribute = user.role !== "viewer";
  const [viewMode, setViewMode] = useState<
    "folders" | "all" | "requests" | "admin"
  >("folders");
  const [openRequestsCount, setOpenRequestsCount] = useState<number>(
    initialOpenRequestsCount
  );
  const [requestPrefillTitle, setRequestPrefillTitle] = useState<string>("");
  const [openRequestCreateNonce, setOpenRequestCreateNonce] = useState<number>(0);
  const [requestsRefreshNonce, setRequestsRefreshNonce] = useState<number>(0);
  const [fulfillingRequest, setFulfillingRequest] =
    useState<NoteRequestItem | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [debouncedQuery, setDebouncedQuery] = useState<string>("");

  // Folder explorer state (collapsed by default on initial load)
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [loadingFolderKeys, setLoadingFolderKeys] = useState<Set<string>>(
    () => new Set()
  );
  const [loadedFolderKeys, setLoadedFolderKeys] = useState<Set<string>>(
    () => new Set()
  );

  // Resource stores
  const [resourcesById, setResourcesById] = useState<Record<string, ResourceItem>>(
    {}
  );
  const [allResourceIds, setAllResourceIds] = useState<string[]>([]);
  const [allResourcesLoaded, setAllResourcesLoaded] = useState<boolean>(false);
  const [loadingAll, setLoadingAll] = useState<boolean>(false);

  const [searchResultIds, setSearchResultIds] = useState<string[]>([]);
  const [loadingSearch, setLoadingSearch] = useState<boolean>(false);
  const [searchMode, setSearchMode] = useState<"hybrid" | "keyword" | "semantic">(
    "hybrid"
  );
  const [effectiveSearchMode, setEffectiveSearchMode] = useState<string>("hybrid");

  // Discovery shelves & facet filter chips
  const [trendingResources, setTrendingResources] = useState<ResourceItem[]>([]);
  const [recentShelfResources, setRecentShelfResources] = useState<ResourceItem[]>(
    []
  );
  const [facets, setFacets] = useState<SearchFacets>({
    semesters: [],
    subjectCodes: [],
    resourceTypes: [],
    examTypes: [],
    academicYears: [],
  });
  const [filters, setFilters] = useState<FilterSelection>({
    semester: null,
    subjectCode: null,
    resourceType: null,
    examType: null,
    academicYear: null,
  });
  const [filteredResultIds, setFilteredResultIds] = useState<string[]>([]);
  const [loadingFiltered, setLoadingFiltered] = useState<boolean>(false);

  // Upload modal state
  const [uploadOpen, setUploadOpen] = useState<boolean>(false);
  const [uploadTargetKey, setUploadTargetKey] = useState<string>("");
  const [uploadInitialTitle, setUploadInitialTitle] = useState<string>("");

  // Comments + Related + Report drawer state
  const [activeCommentResourceId, setActiveCommentResourceId] = useState<
    string | null
  >(null);
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [loadingComments, setLoadingComments] = useState<boolean>(false);
  const [commentBody, setCommentBody] = useState<string>("");
  const [postingComment, setPostingComment] = useState<boolean>(false);
  const [relatedResources, setRelatedResources] = useState<ResourceItem[]>([]);
  const [loadingRelated, setLoadingRelated] = useState<boolean>(false);
  const [reportOpen, setReportOpen] = useState<boolean>(false);
  const [reportReason, setReportReason] = useState<string>("");
  const [reportStatus, setReportStatus] = useState<string | null>(null);
  const [submittingReport, setSubmittingReport] = useState<boolean>(false);

  const hasActiveFilters = Boolean(
    filters.semester ||
      filters.subjectCode ||
      filters.resourceType ||
      filters.examType ||
      filters.academicYear
  );

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchQuery.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const { roots: rootFolders, flatOptions: folderOptions } = useMemo(
    () => buildFolderTree(accounts),
    [accounts]
  );

  const fetchAccounts = useCallback(async () => {
    setLoadingAccounts(true);
    setAccountsError(null);
    try {
      const res = await fetch("/api/accounts", { cache: "no-store" });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setAccountsError(errData.error || `Unable to load folders (HTTP ${res.status}).`);
        return;
      }
      const data = await res.json();
      const list: DriveAccountSection[] = data.accounts || [];
      setAccounts(list);
      setMaxUploadSizeMb(data.maxUploadSizeMb || 25);
    } catch {
      setAccountsError("Network error while loading folders.");
    } finally {
      setLoadingAccounts(false);
    }
  }, []);

  useEffect(() => {
    if (!hasInitialAccounts) {
      fetchAccounts();
    }
  }, [hasInitialAccounts, fetchAccounts]);

  useEffect(() => {
    if (!uploadTargetKey && folderOptions.length > 0) {
      setUploadTargetKey(folderOptions[0].key);
    }
  }, [folderOptions, uploadTargetKey]);

  const mergeResources = useCallback((items: ResourceItem[]) => {
    if (items.length === 0) return;
    setResourcesById((prev) => {
      const next = { ...prev };
      for (const item of items) {
        next[item.id] = item;
      }
      return next;
    });
  }, []);

  const fetchFolderResources = useCallback(
    async (node: FolderTreeNode, force = false) => {
      if (!force && loadedFolderKeys.has(node.key)) return;

      setLoadingFolderKeys((prev) => {
        const next = new Set(prev);
        next.add(node.key);
        return next;
      });

      try {
        const params = new URLSearchParams({
          account: node.accountName,
          folder: node.id,
          limit: "100",
        });
        const res = await fetch(`/api/resources?${params.toString()}`);
        if (res.ok) {
          const data = await res.json();
          const list: ResourceItem[] = data.resources || [];
          mergeResources(list);
          setLoadedFolderKeys((prev) => {
            const next = new Set(prev);
            next.add(node.key);
            return next;
          });
        }
      } finally {
        setLoadingFolderKeys((prev) => {
          const next = new Set(prev);
          next.delete(node.key);
          return next;
        });
      }
    },
    [loadedFolderKeys, mergeResources]
  );

  const fetchAllResources = useCallback(
    async (force = false) => {
      if (!force && allResourcesLoaded) return;
      setLoadingAll(true);
      try {
        const res = await fetch("/api/resources?limit=100");
        if (res.ok) {
          const data = await res.json();
          const list: ResourceItem[] = data.resources || [];
          mergeResources(list);
          setAllResourceIds(list.map((r) => r.id));
          setAllResourcesLoaded(true);
        }
      } finally {
        setLoadingAll(false);
      }
    },
    [allResourcesLoaded, mergeResources]
  );

  const fetchShelves = useCallback(async () => {
    try {
      const res = await fetch("/api/resources/shelves", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      const trending: ResourceItem[] = data.trendingThisWeek || [];
      const recent: ResourceItem[] = data.recentlyAdded || [];
      mergeResources([...trending, ...recent]);
      setTrendingResources(trending);
      setRecentShelfResources(recent);
      if (data.facets) {
        setFacets(data.facets);
      }
    } catch {
      // Non-fatal
    }
  }, [mergeResources]);

  useEffect(() => {
    fetchShelves();
  }, [fetchShelves]);

  // Fetch All Resources only when the user explicitly selects the All Resources tab
  useEffect(() => {
    if (viewMode === "all" && !debouncedQuery && !hasActiveFilters) {
      fetchAllResources();
    }
  }, [viewMode, debouncedQuery, hasActiveFilters, fetchAllResources]);

  // Fetch search results whenever debouncedQuery, searchMode, or filters change
  useEffect(() => {
    if (!debouncedQuery) {
      setSearchResultIds([]);
      return;
    }

    let cancelled = false;
    (async () => {
      setLoadingSearch(true);
      try {
        const params = new URLSearchParams({
          q: debouncedQuery,
          mode: searchMode,
          limit: "100",
        });
        if (filters.semester) params.set("semester", filters.semester);
        if (filters.subjectCode) params.set("subjectCode", filters.subjectCode);
        if (filters.resourceType) params.set("resourceType", filters.resourceType);
        if (filters.examType) params.set("examType", filters.examType);
        if (filters.academicYear) params.set("academicYear", filters.academicYear);

        const res = await fetch(`/api/resources?${params.toString()}`);
        if (res.ok && !cancelled) {
          const data = await res.json();
          const list: ResourceItem[] = data.resources || [];
          mergeResources(list);
          setSearchResultIds(list.map((r) => r.id));
          setEffectiveSearchMode(data.mode || searchMode);
        }
      } finally {
        if (!cancelled) setLoadingSearch(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [debouncedQuery, searchMode, filters, mergeResources]);

  // Fetch filtered resources when metadata filter chips are selected without search text
  useEffect(() => {
    if (debouncedQuery || !hasActiveFilters) {
      setFilteredResultIds([]);
      return;
    }

    let cancelled = false;
    (async () => {
      setLoadingFiltered(true);
      try {
        const params = new URLSearchParams({ limit: "100" });
        if (filters.semester) params.set("semester", filters.semester);
        if (filters.subjectCode) params.set("subjectCode", filters.subjectCode);
        if (filters.resourceType) params.set("resourceType", filters.resourceType);
        if (filters.examType) params.set("examType", filters.examType);
        if (filters.academicYear) params.set("academicYear", filters.academicYear);

        const res = await fetch(`/api/resources?${params.toString()}`);
        if (res.ok && !cancelled) {
          const data = await res.json();
          const list: ResourceItem[] = data.resources || [];
          mergeResources(list);
          setFilteredResultIds(list.map((r) => r.id));
        }
      } finally {
        if (!cancelled) setLoadingFiltered(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [debouncedQuery, hasActiveFilters, filters, mergeResources]);

  function toggleFolder(node: FolderTreeNode) {
    const willExpand = !expandedKeys.has(node.key);
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (willExpand) {
        next.add(node.key);
      } else {
        next.delete(node.key);
      }
      return next;
    });

    if (willExpand) {
      fetchFolderResources(node);
    }
  }

  // Group cached resources by `${account_name}:::${parent_drive_id}` for O(1) lookup per folder
  const resourcesByFolderKey = useMemo(() => {
    const grouped: Record<string, ResourceItem[]> = {};
    for (const res of Object.values(resourcesById)) {
      const key = `${res.account_name}:::${res.parent_drive_id}`;
      if (!grouped[key]) grouped[key] = [];
      grouped[key].push(res);
    }
    for (const list of Object.values(grouped)) {
      list.sort((a, b) =>
        a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" })
      );
    }
    return grouped;
  }, [resourcesById]);

  async function handleVote(resource: ResourceItem, value: 1 | -1) {
    const nextValue = resource.user_vote === value ? 0 : value;
    const res = await fetch(`/api/resources/${resource.id}/vote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ value: nextValue }),
    });
    if (!res.ok) return;
    const data = await res.json();
    setResourcesById((prev) => {
      const existing = prev[resource.id];
      if (!existing) return prev;
      return {
        ...prev,
        [resource.id]: {
          ...existing,
          vote_score: data.score,
          user_vote: data.userVote,
        },
      };
    });
  }

  async function openComments(resource: ResourceItem) {
    setActiveCommentResourceId(resource.id);
    setLoadingComments(true);
    setLoadingRelated(true);
    setRelatedResources([]);
    setReportOpen(false);
    setReportReason("");
    setReportStatus(null);

    try {
      const [commentsRes, relatedRes] = await Promise.all([
        fetch(`/api/resources/${resource.id}/comments`),
        fetch(`/api/resources/${resource.id}/related`),
      ]);
      if (commentsRes.ok) {
        const data = await commentsRes.json();
        setComments(data.comments || []);
      }
      if (relatedRes.ok) {
        const relData = await relatedRes.json();
        const related: ResourceItem[] = relData.related || [];
        mergeResources(related);
        setRelatedResources(related);
      }
    } finally {
      setLoadingComments(false);
      setLoadingRelated(false);
    }
  }

  async function handleSubmitReport(e: React.FormEvent) {
    e.preventDefault();
    if (!activeCommentResourceId || !reportReason.trim()) return;
    setSubmittingReport(true);
    setReportStatus(null);
    try {
      const res = await fetch(
        `/api/resources/${activeCommentResourceId}/report`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: reportReason.trim() }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setReportStatus(data.error || "Failed to submit report.");
        return;
      }
      setReportStatus("Report submitted for moderator review.");
      setReportReason("");
      setReportOpen(false);
    } finally {
      setSubmittingReport(false);
    }
  }

  async function handlePostComment(e: React.FormEvent) {
    e.preventDefault();
    if (!activeCommentResourceId || !commentBody.trim()) return;
    setPostingComment(true);
    try {
      const res = await fetch(
        `/api/resources/${activeCommentResourceId}/comments`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body: commentBody.trim() }),
        }
      );
      if (res.ok) {
        const data = await res.json();
        setComments((prev) => [...prev, data.comment]);
        setCommentBody("");
        setResourcesById((prev) => {
          const existing = prev[activeCommentResourceId];
          if (!existing) return prev;
          return {
            ...prev,
            [activeCommentResourceId]: {
              ...existing,
              comment_count: existing.comment_count + 1,
            },
          };
        });
      }
    } finally {
      setPostingComment(false);
    }
  }

  const handleFoldersAdded = useCallback(
    (accountName: string, addedFolders: DriveFolderItem[]) => {
      if (addedFolders.length === 0) return;
      setAccounts((prev) =>
        prev.map((acc) => {
          if (acc.name !== accountName) return acc;
          const existingIds = new Set(acc.folders.map((f) => f.id));
          const merged = [
            ...acc.folders,
            ...addedFolders.filter((f) => !existingIds.has(f.id)),
          ].sort((a, b) =>
            a.path.localeCompare(b.path, undefined, {
              numeric: true,
              sensitivity: "base",
            })
          );
          return { ...acc, folders: merged };
        })
      );
    },
    []
  );

  const handleUploadedResourceAdded = useCallback(
    (createdResource: UploadedResourceDTO) => {
      setResourcesById((prev) => ({
        ...prev,
        [createdResource.id]: createdResource,
      }));
      setAllResourceIds((prev) =>
        prev.includes(createdResource.id)
          ? prev
          : [createdResource.id, ...prev]
      );
      setRecentShelfResources((prev) => [
        createdResource,
        ...prev.filter((r) => r.id !== createdResource.id),
      ].slice(0, 6));
    },
    []
  );

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  function renderFolderNode(node: FolderTreeNode, depth = 0) {
    const isExpanded = expandedKeys.has(node.key);
    const isLoading = loadingFolderKeys.has(node.key);
    const isLoaded = loadedFolderKeys.has(node.key);
    const directFiles = resourcesByFolderKey[node.key] || [];
    const hasChildrenOrFiles =
      node.children.length > 0 || directFiles.length > 0;

    return (
      <div key={node.key} className="select-none">
        <button
          type="button"
          onClick={() => toggleFolder(node)}
          aria-expanded={isExpanded}
          className={`group flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-left transition ${
            isExpanded
              ? "bg-emerald-50/70 text-slate-900"
              : "text-slate-800 hover:bg-slate-100/80"
          }`}
        >
          <span className="flex min-w-0 items-center gap-2.5">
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
              {node.name}
            </span>
          </span>

          <span className="flex shrink-0 items-center gap-2 text-xs text-slate-400">
            {isLoading && (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600" />
            )}
            {node.children.length > 0 && (
              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">
                {node.children.length} folder{node.children.length === 1 ? "" : "s"}
              </span>
            )}
          </span>
        </button>

        {isExpanded && (
          <div
            className={`mt-1 ml-4 border-l border-slate-200 pl-4 space-y-1.5 pb-1 ${
              depth === 0 ? "mb-2" : ""
            }`}
          >
            {node.children.map((child) => renderFolderNode(child, depth + 1))}

            {isLoading && directFiles.length === 0 ? (
              <div className="flex items-center gap-2 px-3 py-2 text-xs text-slate-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600" />
                <span>Loading files...</span>
              </div>
            ) : (
              directFiles.map((file) => (
                <ResourceCard
                  key={file.id}
                  resource={file}
                  onVote={handleVote}
                  onOpenComments={openComments}
                />
              ))
            )}

            {!isLoading && isLoaded && !hasChildrenOrFiles && (
              <p className="px-3 py-2 text-xs text-slate-400 italic">
                This folder is empty.
              </p>
            )}
          </div>
        )}
      </div>
    );
  }

  const handleAdminResourceRenamed = useCallback(
    (updated: {
      id: string;
      title: string;
      file_name: string;
      drive_modified_at: string;
    }) => {
      setResourcesById((prev) => {
        const existing = prev[updated.id];
        if (!existing) return prev;
        return {
          ...prev,
          [updated.id]: {
            ...existing,
            title: updated.title,
            file_name: updated.file_name,
            drive_modified_at: updated.drive_modified_at,
          },
        };
      });
    },
    []
  );

  const handleAdminResourceDeleted = useCallback((resourceId: string) => {
    setResourcesById((prev) => {
      if (!prev[resourceId]) return prev;
      const next = { ...prev };
      delete next[resourceId];
      return next;
    });
    setAllResourceIds((prev) => prev.filter((id) => id !== resourceId));
    setSearchResultIds((prev) => prev.filter((id) => id !== resourceId));
  }, []);

  const handleAdminFoldersDeleted = useCallback(
    (
      accountName: string,
      deletedFolderIds: string[],
      deletedResourceIds: string[]
    ) => {
      const folderSet = new Set(deletedFolderIds);
      const resourceSet = new Set(deletedResourceIds);

      setAccounts((prev) =>
        prev.map((acc) =>
          acc.name === accountName
            ? { ...acc, folders: acc.folders.filter((f) => !folderSet.has(f.id)) }
            : acc
        )
      );

      setExpandedKeys((prev) => {
        const next = new Set(prev);
        for (const fid of deletedFolderIds) {
          next.delete(`${accountName}:::${fid}`);
        }
        return next;
      });

      setLoadedFolderKeys((prev) => {
        const next = new Set(prev);
        for (const fid of deletedFolderIds) {
          next.delete(`${accountName}:::${fid}`);
        }
        return next;
      });

      if (deletedResourceIds.length > 0) {
        setResourcesById((prev) => {
          const next = { ...prev };
          for (const rid of deletedResourceIds) {
            delete next[rid];
          }
          return next;
        });
        setAllResourceIds((prev) => prev.filter((id) => !resourceSet.has(id)));
        setSearchResultIds((prev) => prev.filter((id) => !resourceSet.has(id)));
      }
    },
    []
  );

  const handleAdminFoldersRestored = useCallback(
    (accountName: string, restoredFolders: DriveFolderItem[]) => {
      if (restoredFolders.length === 0) return;
      setAccounts((prev) =>
        prev.map((acc) => {
          if (acc.name !== accountName) return acc;
          const existingIds = new Set(acc.folders.map((f) => f.id));
          const merged = [
            ...acc.folders,
            ...restoredFolders.filter((f) => !existingIds.has(f.id)),
          ].sort((a, b) =>
            a.path.localeCompare(b.path, undefined, {
              numeric: true,
              sensitivity: "base",
            })
          );
          return { ...acc, folders: merged };
        })
      );
      setAllResourcesLoaded(false);
    },
    []
  );

  const handleAdminFoldersRenamed = useCallback(
    (
      accountName: string,
      updatedFolders: Array<{
        drive_folder_id: string;
        name: string;
        folder_path: string;
      }>
    ) => {
      if (updatedFolders.length === 0) return;
      const updatesById = new Map(
        updatedFolders.map((f) => [f.drive_folder_id, f])
      );

      setAccounts((prev) =>
        prev.map((acc) => {
          if (acc.name !== accountName) return acc;
          return {
            ...acc,
            folders: acc.folders.map((f) => {
              const upd = updatesById.get(f.id);
              return upd
                ? { ...f, name: upd.name, path: upd.folder_path }
                : f;
            }),
          };
        })
      );

      setResourcesById((prev) => {
        let changed = false;
        const next: Record<string, ResourceItem> = {};
        for (const [id, item] of Object.entries(prev)) {
          const upd =
            item.account_name === accountName
              ? updatesById.get(item.parent_drive_id)
              : undefined;
          if (upd) {
            changed = true;
            next[id] = { ...item, folder_path: upd.folder_path };
          } else {
            next[id] = item;
          }
        }
        return changed ? next : prev;
      });
    },
    []
  );

  const activeCommentResource = activeCommentResourceId
    ? resourcesById[activeCommentResourceId] || null
    : null;

  const allResourcesList = useMemo(
    () =>
      allResourceIds
        .map((id) => resourcesById[id])
        .filter((r): r is ResourceItem => Boolean(r)),
    [allResourceIds, resourcesById]
  );

  const searchResultsList = useMemo(
    () =>
      searchResultIds
        .map((id) => resourcesById[id])
        .filter((r): r is ResourceItem => Boolean(r)),
    [searchResultIds, resourcesById]
  );

  const filteredResultsList = useMemo(
    () =>
      filteredResultIds
        .map((id) => resourcesById[id])
        .filter((r): r is ResourceItem => Boolean(r)),
    [filteredResultIds, resourcesById]
  );

  function toggleFilterValue<K extends keyof FilterSelection>(
    key: K,
    val: string
  ) {
    setFilters((prev) => ({
      ...prev,
      [key]: prev[key] === val ? null : val,
    }));
  }

  function clearAllFilters() {
    setFilters({
      semester: null,
      subjectCode: null,
      resourceType: null,
      examType: null,
      academicYear: null,
    });
  }

  const hasFacetChips =
    facets.semesters.length > 0 ||
    facets.resourceTypes.length > 0 ||
    facets.examTypes.length > 0 ||
    facets.subjectCodes.length > 0 ||
    facets.academicYears.length > 0;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      {/* Top Navbar */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-600 text-white">
              <BookOpen className="h-5 w-5" />
            </div>
            <div>
              <span className="text-base font-bold text-slate-900">
                {appName}
              </span>
              <p className="hidden sm:block text-xs text-slate-500">
                Academic Notes &amp; PYQs
              </p>
            </div>
          </div>

          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search notes, subjects, PYQs, or folder names..."
              className="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:bg-white focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setViewMode((prev) =>
                  prev === "requests" ? "folders" : "requests"
                );
              }}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-semibold transition ${
                viewMode === "requests" && !debouncedQuery
                  ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <MessageSquarePlus className="h-4 w-4 text-emerald-600" />
              <span>Requests ({openRequestsCount})</span>
            </button>

            {isModeratorOrAdmin && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setViewMode((prev) => (prev === "admin" ? "folders" : "admin"));
                }}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-semibold transition ${
                  viewMode === "admin" && !debouncedQuery
                    ? "border-amber-300 bg-amber-100 text-amber-900"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                <Shield className="h-4 w-4 text-amber-600" />
                <span className="hidden sm:inline">
                  {isAdmin ? "Admin" : "Moderation"}
                </span>
              </button>
            )}

            {canContribute && (
              <button
                type="button"
                onClick={() => {
                  setFulfillingRequest(null);
                  setUploadInitialTitle("");
                  setUploadOpen(true);
                }}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700"
              >
                <Upload className="h-4 w-4" />
                <span className="hidden sm:inline">Upload</span>
              </button>
            )}

            <div className="hidden md:flex flex-col items-end text-right">
              <span className="text-xs font-semibold text-slate-800">
                {user.email}
              </span>
            </div>

            <button
              type="button"
              onClick={handleLogout}
              title="Sign out"
              className="rounded-xl border border-slate-200 p-2 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Centered Content Area */}
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:px-6">
        {isModeratorOrAdmin && !debouncedQuery && viewMode !== "admin" && viewMode !== "requests" && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs text-amber-900">
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 shrink-0 text-amber-700" />
              <span>
                <strong>{isAdmin ? "Admin" : "Moderator"} access enabled.</strong>{" "}
                Review recent uploads, moderate comments, or manage/restore Drive files.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setViewMode("admin")}
              className="rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-800"
            >
              {isAdmin ? "Open Admin Dashboard" : "Open Moderation"}
            </button>
          </div>
        )}

        {viewMode === "requests" && !debouncedQuery ? (
          <div className="space-y-4">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setViewMode("folders")}
                className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Back to Drive Explorer
              </button>
            </div>
            <RequestsView
              isAdmin={isModeratorOrAdmin}
              folderOptions={folderOptions}
              prefillTitle={requestPrefillTitle}
              openCreateNonce={openRequestCreateNonce}
              refreshNonce={requestsRefreshNonce}
              onOpenCountChange={setOpenRequestsCount}
              onFulfillRequest={(req) => {
                setFulfillingRequest(req);
                if (req.target_folder_id) {
                  const matched = folderOptions.find(
                    (f) => f.id === req.target_folder_id
                  );
                  if (matched) {
                    setUploadTargetKey(matched.key);
                  }
                }
                setUploadInitialTitle(req.title);
                setUploadOpen(true);
              }}
            />
          </div>
        ) : isModeratorOrAdmin && viewMode === "admin" && !debouncedQuery ? (
          <div className="space-y-4">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setViewMode("folders")}
                className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Back to Drive Explorer
              </button>
            </div>
            <AdminDashboard
              userRole={user.role}
              accounts={accounts}
              onResourceRenamed={handleAdminResourceRenamed}
              onResourceDeleted={handleAdminResourceDeleted}
              onFoldersDeleted={handleAdminFoldersDeleted}
              onFoldersRestored={handleAdminFoldersRestored}
              onFoldersRenamed={handleAdminFoldersRenamed}
            />
          </div>
        ) : (
        <>
        {/* Toolbar & View Tabs */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold text-slate-900">
              {debouncedQuery
                ? `Search results for "${debouncedQuery}"`
                : viewMode === "folders"
                ? "Drive Explorer"
                : "All Resources"}
            </h1>
            <p className="text-xs text-slate-500">
              {debouncedQuery
                ? loadingSearch
                  ? "Searching..."
                  : `${searchResultsList.length} matching resource${
                      searchResultsList.length === 1 ? "" : "s"
                    } (${effectiveSearchMode} mode)`
                : hasActiveFilters
                  ? loadingFiltered
                    ? "Filtering..."
                    : `${filteredResultsList.length} filtered resource${
                        filteredResultsList.length === 1 ? "" : "s"
                      }`
                  : viewMode === "folders"
                    ? "Click a folder to expand subfolders and study files"
                    : loadingAll
                      ? "Loading all resources..."
                      : `${allResourcesList.length} resource${
                          allResourcesList.length === 1 ? "" : "s"
                        }`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {debouncedQuery ? (
              <>
                <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
                  {(["hybrid", "keyword", "semantic"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setSearchMode(m)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-semibold capitalize transition ${
                        searchMode === m
                          ? "bg-emerald-600 text-white"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Clear search
                </button>
              </>
            ) : (
              <>
                {viewMode === "folders" && expandedKeys.size > 0 && (
                  <button
                    type="button"
                    onClick={() => setExpandedKeys(new Set())}
                    className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                  >
                    Collapse all
                  </button>
                )}

                <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
                  <button
                    type="button"
                    onClick={() => setViewMode("folders")}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      viewMode === "folders"
                        ? "bg-emerald-600 text-white"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    <span>Folders</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode("all")}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      viewMode === "all"
                        ? "bg-emerald-600 text-white"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5" />
                    <span>All Resources</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Filter Chips Bar (Semester, Resource Type, Exam Type, Subject Code, Academic Year) */}
        {hasFacetChips && (
          <div className="mb-4 rounded-2xl border border-slate-200 bg-white px-3.5 py-3 shadow-sm space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                <Filter className="h-3.5 w-3.5 text-emerald-600" />
                <span>Filter Resources</span>
              </div>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-200"
                >
                  <X className="h-3 w-3" />
                  Clear filters
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {facets.semesters.map((sem) => (
                <button
                  key={`sem:${sem}`}
                  type="button"
                  onClick={() => toggleFilterValue("semester", sem)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                    filters.semester === sem
                      ? "border-emerald-600 bg-emerald-600 text-white"
                      : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  {sem}
                </button>
              ))}

              {facets.resourceTypes.map((rt) => (
                <button
                  key={`rt:${rt}`}
                  type="button"
                  onClick={() => toggleFilterValue("resourceType", rt)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold uppercase transition ${
                    filters.resourceType === rt
                      ? "border-blue-600 bg-blue-600 text-white"
                      : "border-blue-200/80 bg-blue-50/70 text-blue-800 hover:bg-blue-100"
                  }`}
                >
                  {rt}
                </button>
              ))}

              {facets.examTypes.map((et) => (
                <button
                  key={`et:${et}`}
                  type="button"
                  onClick={() => toggleFilterValue("examType", et)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                    filters.examType === et
                      ? "border-purple-600 bg-purple-600 text-white"
                      : "border-purple-200/80 bg-purple-50/70 text-purple-800 hover:bg-purple-100"
                  }`}
                >
                  {et}
                </button>
              ))}

              {facets.academicYears.slice(0, 6).map((yr) => (
                <button
                  key={`yr:${yr}`}
                  type="button"
                  onClick={() => toggleFilterValue("academicYear", yr)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                    filters.academicYear === yr
                      ? "border-amber-600 bg-amber-600 text-white"
                      : "border-amber-200/80 bg-amber-50/70 text-amber-800 hover:bg-amber-100"
                  }`}
                >
                  {yr}
                </button>
              ))}

              {facets.subjectCodes.slice(0, 10).map((sc) => (
                <button
                  key={`sc:${sc}`}
                  type="button"
                  onClick={() => toggleFilterValue("subjectCode", sc)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                    filters.subjectCode === sc
                      ? "border-emerald-700 bg-emerald-700 text-white"
                      : "border-emerald-200 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100"
                  }`}
                >
                  {sc}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* View Content */}
        {debouncedQuery ? (
          loadingSearch ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
              Searching archive...
            </div>
          ) : searchResultsList.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center space-y-3">
              <FileText className="mx-auto h-8 w-8 text-slate-400" />
              <p className="text-sm font-medium text-slate-700">
                No resources matched &ldquo;{debouncedQuery}&rdquo;.
              </p>
              <div className="pt-1">
                <p className="text-xs text-slate-500">
                  Can&apos;t find what you need? Request these notes from fellow students.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setRequestPrefillTitle(debouncedQuery);
                    setOpenRequestCreateNonce((n) => n + 1);
                    setSearchQuery("");
                    setViewMode("requests");
                  }}
                  className="mt-2.5 inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-700"
                >
                  <MessageSquarePlus className="h-4 w-4" />
                  <span>Request these notes</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="grid gap-3">
              {searchResultsList.map((res) => (
                <ResourceCard
                  key={res.id}
                  resource={res}
                  showFolderPath
                  onVote={handleVote}
                  onOpenComments={openComments}
                />
              ))}
            </div>
          )
        ) : hasActiveFilters ? (
          loadingFiltered ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
              Filtering resources...
            </div>
          ) : filteredResultsList.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center space-y-2">
              <FileText className="mx-auto h-8 w-8 text-slate-400" />
              <p className="text-sm font-medium text-slate-700">
                No resources match the selected filter chips.
              </p>
              <button
                type="button"
                onClick={clearAllFilters}
                className="rounded-xl border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Reset filters
              </button>
            </div>
          ) : (
            <div className="grid gap-3">
              {filteredResultsList.map((res) => (
                <ResourceCard
                  key={res.id}
                  resource={res}
                  showFolderPath
                  onVote={handleVote}
                  onOpenComments={openComments}
                />
              ))}
            </div>
          )
        ) : viewMode === "folders" ? (
          <div className="space-y-4">
            {/* Trending This Week & Recently Added Shelves */}
            {(trendingResources.length > 0 || recentShelfResources.length > 0) && (
              <div className="grid gap-4 md:grid-cols-2">
                {trendingResources.length > 0 && (
                  <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <div className="mb-2.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-700">
                      <Flame className="h-4 w-4 text-amber-500" />
                      <span>Trending This Week</span>
                    </div>
                    <div className="space-y-1.5">
                      {trendingResources.slice(0, 4).map((item) => (
                        <button
                          key={`trend:${item.id}`}
                          type="button"
                          onClick={() => openComments(item)}
                          className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-left transition hover:border-emerald-200 hover:bg-emerald-50/40"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-semibold text-slate-900">
                              {item.title}
                            </p>
                            <p className="truncate text-[11px] text-slate-500">
                              {item.folder_path || item.file_name}
                            </p>
                          </div>
                          <span className="shrink-0 rounded-md bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 border border-slate-200">
                            +{item.vote_score} • {item.download_count ?? 0} dl
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {recentShelfResources.length > 0 && (
                  <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <div className="mb-2.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-700">
                      <Clock className="h-4 w-4 text-emerald-600" />
                      <span>Recently Added</span>
                    </div>
                    <div className="space-y-1.5">
                      {recentShelfResources.slice(0, 4).map((item) => (
                        <button
                          key={`recent:${item.id}`}
                          type="button"
                          onClick={() => openComments(item)}
                          className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-left transition hover:border-emerald-200 hover:bg-emerald-50/40"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-semibold text-slate-900">
                              {item.title}
                            </p>
                            <p className="truncate text-[11px] text-slate-500">
                              {item.folder_path || item.file_name}
                            </p>
                          </div>
                          <span className="shrink-0 text-[11px] font-medium text-slate-400">
                            {new Date(item.created_at).toLocaleDateString()}
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            )}

            <div className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4 shadow-sm">
              {loadingAccounts ? (
                <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
                  <span>Loading folders...</span>
                </div>
              ) : accountsError ? (
                <div className="py-12 text-center">
                  <p className="text-sm font-medium text-red-700">{accountsError}</p>
                  <button
                    type="button"
                    onClick={fetchAccounts}
                    className="mt-3 rounded-xl border border-slate-200 bg-white px-4 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Retry
                  </button>
                </div>
              ) : rootFolders.length === 0 ? (
                <div className="py-12 text-center">
                  <Folder className="mx-auto h-8 w-8 text-slate-300" />
                  <p className="mt-2 text-sm font-medium text-slate-700">
                    No folders available yet.
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Sync Drive folders to populate the explorer.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {rootFolders.map((root) => (
                    <div key={root.key} className="py-1 first:pt-0 last:pb-0">
                      {renderFolderNode(root, 0)}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : loadingAll ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            Loading all resources...
          </div>
        ) : allResourcesList.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
            <FileText className="mx-auto h-8 w-8 text-slate-400" />
            <p className="mt-2 text-sm font-medium text-slate-700">
              No resources uploaded or synced yet.
            </p>
          </div>
        ) : (
          <div className="grid gap-3">
            {allResourcesList.map((res) => (
              <ResourceCard
                key={res.id}
                resource={res}
                showFolderPath
                onVote={handleVote}
                onOpenComments={openComments}
              />
            ))}
          </div>
        )}
        </>
        )}
      </main>

      {/* Upload Modal */}
      <UploadModal
        open={uploadOpen}
        onClose={() => {
          setUploadOpen(false);
          setFulfillingRequest(null);
          setUploadInitialTitle("");
        }}
        rootFolders={rootFolders}
        folderOptions={folderOptions}
        selectedFolderKey={uploadTargetKey}
        onSelectedFolderKeyChange={setUploadTargetKey}
        maxUploadSizeMb={maxUploadSizeMb}
        fulfillingRequest={fulfillingRequest}
        initialTitle={uploadInitialTitle}
        onFoldersCreated={handleFoldersAdded}
        onResourceUploaded={handleUploadedResourceAdded}
        onRequestFulfilled={() => {
          setFulfillingRequest(null);
          setOpenRequestsCount((prev) => Math.max(0, prev - 1));
          setRequestsRefreshNonce((n) => n + 1);
        }}
        onExpandFolderKey={(key) => {
          setExpandedKeys((prev) => {
            const next = new Set(prev);
            next.add(key);
            return next;
          });
        }}
      />

      {/* Resource Details, Related Resources & Discussion Drawer */}
      {activeCommentResource && (
        <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/40">
          <div className="flex h-full w-full max-w-md flex-col bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div className="min-w-0">
                <h2 className="truncate text-base font-bold text-slate-900">
                  {activeCommentResource.title}
                </h2>
                <p className="truncate text-xs text-slate-500">
                  {activeCommentResource.folder_path || activeCommentResource.file_name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveCommentResourceId(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Quick Actions & Metadata Badges */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={`/api/resources/${activeCommentResource.id}/download`}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </a>
                  <a
                    href={`/api/resources/${activeCommentResource.id}/download?inline=1`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Preview
                  </a>
                  {canContribute && (
                    <button
                      type="button"
                      onClick={() => setReportOpen((prev) => !prev)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                    >
                      <Flag className="h-3.5 w-3.5" />
                      Report
                    </button>
                  )}
                </div>

                {reportStatus && (
                  <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                    {reportStatus}
                  </p>
                )}

                {reportOpen && (
                  <form
                    onSubmit={handleSubmitReport}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2"
                  >
                    <input
                      type="text"
                      value={reportReason}
                      onChange={(e) => setReportReason(e.target.value)}
                      placeholder="Describe issue (wrong folder, corrupted PDF, spam...)"
                      maxLength={200}
                      required
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-emerald-600 focus:outline-none"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setReportOpen(false)}
                        className="rounded-lg px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-200"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={submittingReport || !reportReason.trim()}
                        className="rounded-lg bg-red-600 px-3 py-1 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                      >
                        {submittingReport ? "Sending..." : "Submit Report"}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Related Resources Panel */}
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-600">
                  <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
                  <span>Related Resources</span>
                </div>
                {loadingRelated ? (
                  <p className="text-xs text-slate-500">Finding related notes...</p>
                ) : relatedResources.length === 0 ? (
                  <p className="text-xs text-slate-400">
                    No related resources matched yet.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {relatedResources.map((rel) => (
                      <button
                        key={`rel:${rel.id}`}
                        type="button"
                        onClick={() => openComments(rel)}
                        className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-left transition hover:border-emerald-300 hover:bg-emerald-50/50"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold text-slate-900">
                            {rel.title}
                          </p>
                          <p className="truncate text-[11px] text-slate-500">
                            {rel.folder_path || rel.file_name}
                          </p>
                        </div>
                        {rel.subject_code && (
                          <span className="shrink-0 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                            {rel.subject_code}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Student Discussion */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-600">
                  Student Discussion
                </h3>
                {loadingComments ? (
                  <p className="text-sm text-slate-500">Loading comments...</p>
                ) : comments.length === 0 ? (
                  <p className="text-sm text-slate-500">
                    No comments yet. Start the discussion below.
                  </p>
                ) : (
                  comments.map((c) => (
                    <div
                      key={c.id}
                      className="rounded-xl border border-slate-200 bg-slate-50 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-800">
                          {c.author_email}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {new Date(c.created_at).toLocaleDateString()}
                        </span>
                      </div>
                      <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">
                        {c.body}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>

            {canContribute && (
              <form
                onSubmit={handlePostComment}
                className="border-t border-slate-200 p-4 flex gap-2"
              >
                <input
                  type="text"
                  value={commentBody}
                  onChange={(e) => setCommentBody(e.target.value)}
                  placeholder="Write a helpful comment..."
                  maxLength={2000}
                  className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={postingComment || !commentBody.trim()}
                  className="inline-flex items-center justify-center rounded-xl bg-emerald-600 px-3.5 py-2 text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <Send className="h-4 w-4" />
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
