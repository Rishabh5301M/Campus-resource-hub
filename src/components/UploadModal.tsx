"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  CopyCheck,
  ExternalLink,
  FileText,
  Folder,
  FolderPlus,
  Loader2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import FolderTreeSelect from "./FolderTreeSelect";
import type { DriveFolderItem, FolderTreeNode } from "@/lib/folder-tree";
import type { NoteRequestItem } from "./RequestsView";
import {
  EXAM_TYPES,
  inferResourceMetadata,
  RESOURCE_TYPES,
  type ExamType,
  type ResourceType,
} from "@/lib/auto-tagger";

export interface UploadedResourceDTO {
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
  vote_score: number;
  user_vote: number;
  comment_count: number;
}

interface NearDuplicateMatch {
  id: string;
  title: string;
  fileName: string;
  folderPath: string | null;
  similarityScore: number;
  reason: string;
  viewUrl: string;
}

interface QueuedUploadItem {
  localId: string;
  file: File;
  relativeFolderPath: string; // e.g. "" or "PHYSICS/PYQ"
  status: "pending" | "uploading" | "saving" | "uploaded" | "duplicate" | "failed";
  progress: number;
  error?: string;
  duplicateMessage?: string;
  duplicateViewUrl?: string;
  nearDuplicates?: NearDuplicateMatch[];
  nearDuplicateConfirmed?: boolean;
}

const ACCEPTED_EXTENSIONS =
  ".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,.docx,.pptx,.xlsx,.zip";
const IGNORED_JUNK_NAMES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);
const UPLOAD_CONCURRENCY = 3;

function isJunkFile(fileName: string): boolean {
  const lower = fileName.trim().toLowerCase();
  return (
    !lower ||
    IGNORED_JUNK_NAMES.has(lower) ||
    lower.startsWith("._")
  );
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** idx).toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

async function readAllDirectoryEntries(
  reader: FileSystemDirectoryReader
): Promise<FileSystemEntry[]> {
  const all: FileSystemEntry[] = [];
  while (true) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) break;
    all.push(...batch);
  }
  return all;
}

async function collectEntriesFromEntry(
  entry: FileSystemEntry,
  parentRelPath: string
): Promise<Array<{ file: File; relativeFolderPath: string }>> {
  if (entry.isFile) {
    if (isJunkFile(entry.name)) return [];
    const file = await new Promise<File>((resolve, reject) => {
      (entry as FileSystemFileEntry).file(resolve, reject);
    });
    if (isJunkFile(file.name)) return [];
    return [{ file, relativeFolderPath: parentRelPath }];
  }

  if (entry.isDirectory) {
    if (isJunkFile(entry.name)) return [];
    const dirReader = (entry as FileSystemDirectoryEntry).createReader();
    const children = await readAllDirectoryEntries(dirReader);
    const nextRelPath = parentRelPath
      ? `${parentRelPath}/${entry.name}`
      : entry.name;
    const collected: Array<{ file: File; relativeFolderPath: string }> = [];
    for (const child of children) {
      const nested = await collectEntriesFromEntry(child, nextRelPath);
      collected.push(...nested);
    }
    return collected;
  }

  return [];
}

function uploadSingleFileXhr(params: {
  formData: FormData;
  onProgress: (pct: number, phase: "uploading" | "saving") => void;
}): Promise<{ status: number; data: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/resources/upload");

    xhr.upload.addEventListener("progress", (event) => {
      if (!event.lengthComputable || event.total <= 0) return;
      const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
      params.onProgress(pct, pct >= 100 ? "saving" : "uploading");
    });

    xhr.upload.addEventListener("load", () => {
      params.onProgress(100, "saving");
    });

    xhr.addEventListener("load", () => {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = xhr.responseText ? JSON.parse(xhr.responseText) : {};
      } catch {
        parsed = { error: "Unexpected response from server." };
      }
      resolve({ status: xhr.status, data: parsed });
    });

    xhr.addEventListener("error", () => {
      reject(new Error("Network error while uploading file."));
    });

    xhr.addEventListener("abort", () => {
      reject(new Error("Upload was cancelled."));
    });

    xhr.send(params.formData);
  });
}

interface UploadModalProps {
  open: boolean;
  onClose: () => void;
  rootFolders: FolderTreeNode[];
  folderOptions: FolderTreeNode[];
  selectedFolderKey: string;
  onSelectedFolderKeyChange: (key: string) => void;
  maxUploadSizeMb: number;
  fulfillingRequest: NoteRequestItem | null;
  initialTitle?: string;
  onFoldersCreated: (
    accountName: string,
    createdFolders: DriveFolderItem[]
  ) => void;
  onResourceUploaded: (resource: UploadedResourceDTO) => void;
  onRequestFulfilled: () => void;
  onExpandFolderKey: (key: string) => void;
}

export default function UploadModal({
  open,
  onClose,
  rootFolders,
  folderOptions,
  selectedFolderKey,
  onSelectedFolderKeyChange,
  maxUploadSizeMb,
  fulfillingRequest,
  initialTitle = "",
  onFoldersCreated,
  onResourceUploaded,
  onRequestFulfilled,
  onExpandFolderKey,
}: UploadModalProps) {
  const [queue, setQueue] = useState<QueuedUploadItem[]>([]);
  const [customTitle, setCustomTitle] = useState<string>(initialTitle);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [batchRunning, setBatchRunning] = useState<boolean>(false);
  const [batchStageText, setBatchStageText] = useState<string>("");
  const [batchError, setBatchError] = useState<string | null>(null);
  const [batchDoneSummary, setBatchDoneSummary] = useState<{
    uploaded: number;
    duplicates: number;
    failed: number;
  } | null>(null);

  // Editable auto-tagged metadata confirmation state
  const [metaSubjectCode, setMetaSubjectCode] = useState<string>("");
  const [metaSemester, setMetaSemester] = useState<string>("");
  const [metaResourceType, setMetaResourceType] = useState<ResourceType>("other");
  const [metaExamType, setMetaExamType] = useState<ExamType>(null);
  const [metaAcademicYear, setMetaAcademicYear] = useState<string>("");
  const [metaTagsInput, setMetaTagsInput] = useState<string>("");
  const [metaManuallyEdited, setMetaManuallyEdited] = useState<boolean>(false);

  const filesInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const selectedFolderNode = useMemo(
    () => folderOptions.find((f) => f.key === selectedFolderKey) || null,
    [folderOptions, selectedFolderKey]
  );

  // Sync initialTitle when fulfilling a request opens the modal
  React.useEffect(() => {
    if (open) {
      setCustomTitle(initialTitle);
      setBatchError(null);
      setBatchDoneSummary(null);
      setMetaManuallyEdited(false);
    }
  }, [open, initialTitle]);

  // Re-infer metadata chips automatically from destination folder + first queued file until manually edited
  React.useEffect(() => {
    if (!open || metaManuallyEdited) return;
    const first = queue[0];
    const combinedFolderPath = [
      selectedFolderNode?.path || "",
      first?.relativeFolderPath ? first.relativeFolderPath.split("/").join(" / ") : "",
    ]
      .filter(Boolean)
      .join(" / ");

    const inferred = inferResourceMetadata({
      folderPath: combinedFolderPath,
      fileName: first?.file.name || "",
      title: queue.length === 1 ? customTitle : "",
    });

    setMetaSubjectCode(inferred.subjectCode || "");
    setMetaSemester(inferred.semester || "");
    setMetaResourceType(inferred.resourceType);
    setMetaExamType(inferred.examType);
    setMetaAcademicYear(inferred.academicYear || "");
    setMetaTagsInput(inferred.tags.join(", "));
  }, [
    open,
    metaManuallyEdited,
    selectedFolderNode,
    queue,
    customTitle,
  ]);

  const subfolderCount = useMemo(() => {
    const set = new Set(
      queue.map((q) => q.relativeFolderPath).filter((p) => p.length > 0)
    );
    return set.size;
  }, [queue]);

  const pendingOrRetryCount = useMemo(
    () =>
      queue.filter((q) => q.status === "pending" || q.status === "failed")
        .length,
    [queue]
  );

  const completedInCurrentBatch = useMemo(
    () =>
      queue.filter(
        (q) =>
          q.status === "uploaded" ||
          q.status === "duplicate" ||
          q.status === "failed"
      ).length,
    [queue]
  );

  if (!open) return null;

  function appendFilesToQueue(
    incoming: Array<{ file: File; relativeFolderPath: string }>
  ) {
    setBatchError(null);
    setBatchDoneSummary(null);

    const addedItems: QueuedUploadItem[] = [];

    setQueue((prev) => {
      const existingSignatures = new Set(
        prev.map(
          (item) =>
            `${item.relativeFolderPath}/${item.file.name}:${item.file.size}:${item.file.lastModified}`
        )
      );
      const next = [...prev];
      for (const entry of incoming) {
        if (isJunkFile(entry.file.name)) continue;
        const cleanRel = entry.relativeFolderPath
          .split(/[\\/]/)
          .map((s) => s.trim())
          .filter((s) => s.length > 0 && s !== "." && s !== "..")
          .join("/");
        const sig = `${cleanRel}/${entry.file.name}:${entry.file.size}:${entry.file.lastModified}`;
        if (existingSignatures.has(sig)) continue;
        existingSignatures.add(sig);
        const queued: QueuedUploadItem = {
          localId: `${sig}-${Math.random().toString(36).slice(2, 9)}`,
          file: entry.file,
          relativeFolderPath: cleanRel,
          status: "pending",
          progress: 0,
        };
        next.push(queued);
        addedItems.push(queued);
      }
      return next;
    });

    // Non-blocking pg_trgm near-duplicate check for newly queued files (cap first 15 per drop)
    for (const item of addedItems.slice(0, 15)) {
      void (async () => {
        try {
          const res = await fetch("/api/resources/check-duplicate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              fileName: item.file.name,
              title: item.file.name.replace(/\.[^/.]+$/, ""),
            }),
          });
          if (!res.ok) return;
          const data = await res.json();
          const near: NearDuplicateMatch[] = data.nearDuplicates || [];
          if (near.length > 0) {
            setQueue((prev) =>
              prev.map((q) =>
                q.localId === item.localId ? { ...q, nearDuplicates: near } : q
              )
            );
          }
        } catch {
          // Non-blocking soft warning check
        }
      })();
    }
  }

  function handleSelectFilesChange(e: React.ChangeEvent<HTMLInputElement>) {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const entries = Array.from(fileList).map((file) => ({
      file,
      relativeFolderPath: "",
    }));
    appendFilesToQueue(entries);
    e.target.value = "";
  }

  function handleSelectFolderChange(e: React.ChangeEvent<HTMLInputElement>) {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const entries = Array.from(fileList).map((file) => {
      const rel = (file as File & { webkitRelativePath?: string })
        .webkitRelativePath;
      let relativeFolderPath = "";
      if (rel && rel.includes("/")) {
        const parts = rel.split("/");
        parts.pop(); // drop filename
        relativeFolderPath = parts.join("/");
      }
      return { file, relativeFolderPath };
    });
    appendFilesToQueue(entries);
    e.target.value = "";
  }

  async function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (batchRunning) return;

    const items = e.dataTransfer?.items;
    if (items && items.length > 0) {
      const collected: Array<{ file: File; relativeFolderPath: string }> = [];
      const entries: FileSystemEntry[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const entry = item.webkitGetAsEntry?.();
        if (entry) {
          entries.push(entry);
        } else {
          const fallbackFile = item.getAsFile();
          if (fallbackFile) {
            collected.push({ file: fallbackFile, relativeFolderPath: "" });
          }
        }
      }

      for (const entry of entries) {
        try {
          const nested = await collectEntriesFromEntry(entry, "");
          collected.push(...nested);
        } catch (err) {
          console.warn("[DROP PARSE ERROR]", err);
        }
      }

      appendFilesToQueue(collected);
      return;
    }

    const fallbackFiles = e.dataTransfer?.files;
    if (fallbackFiles && fallbackFiles.length > 0) {
      appendFilesToQueue(
        Array.from(fallbackFiles).map((file) => ({
          file,
          relativeFolderPath: "",
        }))
      );
    }
  }

  function removeQueueItem(localId: string) {
    setQueue((prev) => prev.filter((item) => item.localId !== localId));
    setBatchDoneSummary(null);
  }

  function handleCloseModal() {
    if (batchRunning) return;
    setQueue([]);
    setCustomTitle("");
    setBatchError(null);
    setBatchDoneSummary(null);
    onClose();
  }

  async function handleUploadSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBatchError(null);
    setBatchDoneSummary(null);

    const targetNode = folderOptions.find((f) => f.key === selectedFolderKey);
    if (!targetNode) {
      setBatchError("Please select a destination folder.");
      return;
    }

    const toUpload = queue.filter(
      (item) => item.status === "pending" || item.status === "failed"
    );
    if (toUpload.length === 0) {
      setBatchError("Please add at least one file or folder to upload.");
      return;
    }

    setBatchRunning(true);
    setQueue((prev) =>
      prev.map((item) =>
        item.status === "failed"
          ? { ...item, status: "pending", progress: 0, error: undefined }
          : item
      )
    );

    try {
      // 1. Ensure nested subfolders exist in Drive + Supabase if needed
      const relativePaths = Array.from(
        new Set(
          toUpload
            .map((item) => item.relativeFolderPath)
            .filter((p) => p.length > 0)
        )
      );

      let pathMap: Record<string, string> = {};
      if (relativePaths.length > 0) {
        setBatchStageText("Creating folders...");
        const ensureRes = await fetch("/api/folders/ensure", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            accountName: targetNode.accountName,
            destinationFolderId: targetNode.id,
            relativePaths,
          }),
        });
        const ensureData = await ensureRes.json().catch(() => ({}));
        if (!ensureRes.ok) {
          throw new Error(
            ensureData.error || "Failed to prepare destination folders."
          );
        }

        pathMap = ensureData.pathMap || {};
        const createdFolders: DriveFolderItem[] =
          ensureData.createdFolders || [];
        if (createdFolders.length > 0) {
          onFoldersCreated(targetNode.accountName, createdFolders);
        }
      }

      // 2. Upload queued files with bounded concurrency (3 at a time)
      const isSingleFileUpload = queue.length === 1;
      const maxBytes = maxUploadSizeMb * 1024 * 1024;
      let cursor = 0;
      let uploadedCount = 0;
      let duplicateCount = 0;
      let failedCount = 0;
      let fulfilledHandled = false;

      const updateItem = (
        localId: string,
        patch: Partial<QueuedUploadItem>
      ) => {
        setQueue((prev) =>
          prev.map((q) => (q.localId === localId ? { ...q, ...patch } : q))
        );
      };

      const worker = async () => {
        while (cursor < toUpload.length) {
          const index = cursor++;
          const item = toUpload[index];

          if (item.file.size > maxBytes) {
            failedCount++;
            updateItem(item.localId, {
              status: "failed",
              progress: 0,
              error: `Exceeds ${maxUploadSizeMb} MB limit`,
            });
            continue;
          }

          const resolvedFolderId = item.relativeFolderPath
            ? pathMap[item.relativeFolderPath] || targetNode.id
            : targetNode.id;

          updateItem(item.localId, {
            status: "uploading",
            progress: 0,
            error: undefined,
          });

          try {
            const formData = new FormData();
            formData.set("accountName", targetNode.accountName);
            formData.set("folderId", resolvedFolderId);
            if (isSingleFileUpload && customTitle.trim()) {
              formData.set("title", customTitle.trim());
            }
            if (isSingleFileUpload || metaManuallyEdited) {
              if (metaSubjectCode.trim()) {
                formData.set("subjectCode", metaSubjectCode.trim());
              }
              if (metaSemester.trim()) {
                formData.set("semester", metaSemester.trim());
              }
              if (metaResourceType && metaResourceType !== "other") {
                formData.set("resourceType", metaResourceType);
              }
              if (metaExamType) {
                formData.set("examType", metaExamType);
              }
              if (metaAcademicYear.trim()) {
                formData.set("academicYear", metaAcademicYear.trim());
              }
              if (metaTagsInput.trim()) {
                formData.set("tags", metaTagsInput.trim());
              }
            }
            if (fulfillingRequest && !fulfilledHandled) {
              formData.set("requestId", fulfillingRequest.id);
            }
            formData.set("file", item.file);

            const { status, data } = await uploadSingleFileXhr({
              formData,
              onProgress: (pct, phase) => {
                updateItem(item.localId, {
                  status: phase,
                  progress: pct,
                });
              },
            });

            if (status >= 200 && status < 300) {
              uploadedCount++;
              updateItem(item.localId, {
                status: "uploaded",
                progress: 100,
              });

              const createdResource = data.resource as
                | UploadedResourceDTO
                | undefined;
              if (createdResource && createdResource.id) {
                onResourceUploaded(createdResource);
              }

              if (data.fulfilledRequestId && !fulfilledHandled) {
                fulfilledHandled = true;
                onRequestFulfilled();
              }
            } else if (status === 409 && data.duplicate) {
              duplicateCount++;
              const dup = data.duplicate as { viewUrl?: string };
              updateItem(item.localId, {
                status: "duplicate",
                progress: 100,
                duplicateMessage:
                  typeof data.error === "string"
                    ? data.error
                    : "Duplicate file skipped.",
                duplicateViewUrl: dup.viewUrl,
              });
            } else {
              failedCount++;
              updateItem(item.localId, {
                status: "failed",
                progress: 0,
                error:
                  typeof data.error === "string"
                    ? data.error
                    : `Upload failed (HTTP ${status})`,
              });
            }
          } catch (err) {
            failedCount++;
            updateItem(item.localId, {
              status: "failed",
              progress: 0,
              error:
                err instanceof Error
                  ? err.message
                  : "Network error while uploading.",
            });
          }
        }
      };

      setBatchStageText("");
      const workers = Array.from(
        { length: Math.min(UPLOAD_CONCURRENCY, toUpload.length) },
        () => worker()
      );
      await Promise.all(workers);

      onExpandFolderKey(targetNode.key);
      if (isSingleFileUpload && uploadedCount === 1) {
        setCustomTitle("");
      }

      setBatchDoneSummary({
        uploaded: uploadedCount,
        duplicates: duplicateCount,
        failed: failedCount,
      });
    } catch (err) {
      setBatchError(
        err instanceof Error ? err.message : "Failed to complete batch upload."
      );
    } finally {
      setBatchRunning(false);
      setBatchStageText("");
    }
  }

  const singleItem = queue.length === 1 ? queue[0] : null;
  const totalBatchItems = queue.length;

  let submitLabel = "Upload";
  if (batchRunning) {
    if (batchStageText) {
      submitLabel = batchStageText;
    } else if (singleItem) {
      submitLabel =
        singleItem.status === "saving"
          ? "Saving..."
          : `Uploading ${singleItem.progress}%...`;
    } else {
      const currentNum = Math.min(completedInCurrentBatch + 1, totalBatchItems);
      submitLabel = `Uploading ${currentNum} of ${totalBatchItems} files...`;
    }
  } else if (pendingOrRetryCount > 0) {
    submitLabel =
      pendingOrRetryCount === 1
        ? "Upload File"
        : `Upload ${pendingOrRetryCount} Files`;
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="w-full max-w-xl rounded-2xl bg-white p-6 shadow-xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between shrink-0">
          <h2 className="text-lg font-bold text-slate-900">
            {fulfillingRequest ? "Fulfill Note Request" : "Upload Resources"}
          </h2>
          <button
            type="button"
            onClick={handleCloseModal}
            disabled={batchRunning}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {fulfillingRequest && (
          <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900 shrink-0">
            <p className="font-semibold">
              Fulfilling request: {fulfillingRequest.title}
            </p>
            <p className="mt-0.5 text-emerald-800">
              Requested by: {fulfillingRequest.requester_email}
            </p>
          </div>
        )}

        <form
          onSubmit={handleUploadSubmit}
          className="mt-4 space-y-4 overflow-y-auto pr-0.5"
        >
          {/* Destination Folder Tree Selector */}
          <div>
            <label className="block text-xs font-semibold text-slate-700">
              Destination Folder
            </label>
            <FolderTreeSelect
              roots={rootFolders}
              flatOptions={folderOptions}
              value={selectedFolderKey}
              onChange={onSelectedFolderKeyChange}
            />
          </div>

          {/* Optional Custom Title (ONLY when exactly 1 file is selected) */}
          {queue.length === 1 && (
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Title (optional)
              </label>
              <input
                type="text"
                value={customTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
                disabled={batchRunning}
                placeholder="e.g. DSA Mid-Sem Notes 2026"
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none disabled:bg-slate-50"
              />
            </div>
          )}

          {/* Drag & Drop Zone + Select Files / Select Folder buttons */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Files or Folders (Max {maxUploadSizeMb} MB per file — uploaded unmodified)
            </label>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!batchRunning) setIsDragging(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragging(false);
              }}
              onDrop={handleDrop}
              className={`rounded-2xl border-2 border-dashed p-5 text-center transition ${
                isDragging
                  ? "border-emerald-500 bg-emerald-50/70"
                  : "border-slate-300 bg-slate-50/60 hover:border-slate-400"
              }`}
            >
              <Upload className="mx-auto h-7 w-7 text-emerald-600" />
              <p className="mt-2 text-sm font-semibold text-slate-800">
                Drag &amp; drop files or folders here
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Preserves nested subfolders automatically and ignores OS junk files
              </p>

              <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  disabled={batchRunning}
                  onClick={() => filesInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 shadow-sm transition hover:bg-slate-50 disabled:opacity-50"
                >
                  <FileText className="h-3.5 w-3.5 text-emerald-600" />
                  <span>Select Files</span>
                </button>

                <button
                  type="button"
                  disabled={batchRunning}
                  onClick={() => folderInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 shadow-sm transition hover:bg-slate-50 disabled:opacity-50"
                >
                  <FolderPlus className="h-3.5 w-3.5 text-amber-500" />
                  <span>Select Folder</span>
                </button>
              </div>

              <input
                ref={filesInputRef}
                type="file"
                multiple
                accept={ACCEPTED_EXTENSIONS}
                onChange={handleSelectFilesChange}
                className="hidden"
              />
              <input
                ref={folderInputRef}
                type="file"
                multiple
                onChange={handleSelectFolderChange}
                className="hidden"
                {...({
                  webkitdirectory: "",
                  directory: "",
                } as React.InputHTMLAttributes<HTMLInputElement>)}
              />
            </div>
          </div>

          {/* Editable Auto-Tagged Metadata Confirmation */}
          {queue.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
                  <span>Auto-Detected Tags (editable)</span>
                </div>
                {metaManuallyEdited && (
                  <button
                    type="button"
                    onClick={() => setMetaManuallyEdited(false)}
                    className="text-[11px] font-medium text-emerald-700 hover:underline"
                  >
                    Reset to auto-detect
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    Subject Code
                  </label>
                  <input
                    type="text"
                    value={metaSubjectCode}
                    onChange={(e) => {
                      setMetaManuallyEdited(true);
                      setMetaSubjectCode(e.target.value);
                    }}
                    placeholder="e.g. CS2001"
                    className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs focus:border-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    Semester
                  </label>
                  <input
                    type="text"
                    value={metaSemester}
                    onChange={(e) => {
                      setMetaManuallyEdited(true);
                      setMetaSemester(e.target.value);
                    }}
                    placeholder="e.g. Sem 2"
                    className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs focus:border-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    Type
                  </label>
                  <select
                    value={metaResourceType}
                    onChange={(e) => {
                      setMetaManuallyEdited(true);
                      setMetaResourceType(e.target.value as ResourceType);
                    }}
                    className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs focus:border-emerald-600 focus:outline-none"
                  >
                    {RESOURCE_TYPES.map((rt) => (
                      <option key={rt} value={rt}>
                        {rt}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    Exam / Year
                  </label>
                  <div className="mt-0.5 flex gap-1">
                    <select
                      value={metaExamType || ""}
                      onChange={(e) => {
                        setMetaManuallyEdited(true);
                        setMetaExamType(
                          (e.target.value || null) as ExamType
                        );
                      }}
                      className="w-1/2 rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-xs focus:border-emerald-600 focus:outline-none"
                    >
                      <option value="">Any</option>
                      {EXAM_TYPES.map((et) => (
                        <option key={et} value={et}>
                          {et}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={metaAcademicYear}
                      onChange={(e) => {
                        setMetaManuallyEdited(true);
                        setMetaAcademicYear(e.target.value);
                      }}
                      placeholder="2024"
                      className="w-1/2 rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-xs focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  Tags (comma-separated)
                </label>
                <input
                  type="text"
                  value={metaTagsInput}
                  onChange={(e) => {
                    setMetaManuallyEdited(true);
                    setMetaTagsInput(e.target.value);
                  }}
                  placeholder="physics, pyq, mid-sem, 2024"
                  className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs focus:border-emerald-600 focus:outline-none"
                />
              </div>
            </div>
          )}

          {/* Queued Files Preview List */}
          {queue.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white">
              <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-3 py-2 text-xs">
                <span className="font-semibold text-slate-700">
                  {queue.length} file{queue.length === 1 ? "" : "s"} queued
                  {subfolderCount > 0
                    ? ` across ${subfolderCount} subfolder${subfolderCount === 1 ? "" : "s"}`
                    : ""}
                </span>

                {!batchRunning && (
                  <button
                    type="button"
                    onClick={() => {
                      setQueue([]);
                      setBatchDoneSummary(null);
                    }}
                    className="font-medium text-slate-500 hover:text-red-600"
                  >
                    Clear all
                  </button>
                )}
              </div>

              <div className="max-h-52 overflow-y-auto divide-y divide-slate-100">
                {queue.map((item) => (
                  <div
                    key={item.localId}
                    className="flex items-center justify-between gap-2.5 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        <span className="truncate font-medium text-slate-900">
                          {item.file.name}
                        </span>
                        <span className="shrink-0 text-[11px] text-slate-400">
                          ({formatBytes(item.file.size)})
                        </span>
                      </div>

                      {item.relativeFolderPath && (
                        <div className="flex items-center gap-1 text-[11px] text-slate-500">
                          <Folder className="h-3 w-3 shrink-0 text-amber-500" />
                          <span className="truncate">
                            {item.relativeFolderPath.split("/").join(" / ")}
                          </span>
                        </div>
                      )}

                      {item.status === "pending" &&
                        item.nearDuplicates &&
                        item.nearDuplicates.length > 0 &&
                        !item.nearDuplicateConfirmed && (
                          <div className="mt-1 flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-900">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                            <span>
                              Similar file exists:{" "}
                              <strong>
                                {item.nearDuplicates[0].folderPath
                                  ? `${item.nearDuplicates[0].folderPath} / `
                                  : ""}
                                {item.nearDuplicates[0].fileName}
                              </strong>{" "}
                              ({Math.round(item.nearDuplicates[0].similarityScore * 100)}% match)
                            </span>
                            <a
                              href={item.nearDuplicates[0].viewUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="font-semibold underline hover:text-amber-950"
                            >
                              Preview
                            </a>
                            <button
                              type="button"
                              onClick={() =>
                                setQueue((prev) =>
                                  prev.map((q) =>
                                    q.localId === item.localId
                                      ? { ...q, nearDuplicateConfirmed: true }
                                      : q
                                  )
                                )
                              }
                              className="font-semibold text-emerald-800 underline"
                            >
                              Continue anyway
                            </button>
                          </div>
                        )}

                      {item.status === "duplicate" && item.duplicateMessage && (
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-amber-800">
                          <span>{item.duplicateMessage}</span>
                          {item.duplicateViewUrl && (
                            <a
                              href={item.duplicateViewUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-0.5 font-semibold underline hover:text-amber-950"
                            >
                              <ExternalLink className="h-3 w-3" />
                              View
                            </a>
                          )}
                        </div>
                      )}

                      {item.status === "failed" && item.error && (
                        <p className="text-[11px] text-red-700">{item.error}</p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {item.status === "pending" && (
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                          Queued
                        </span>
                      )}
                      {item.status === "uploading" && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          {item.progress}%
                        </span>
                      )}
                      {item.status === "saving" && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          Saving...
                        </span>
                      )}
                      {item.status === "uploaded" && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                          <CheckCircle2 className="h-3 w-3" />
                          Uploaded
                        </span>
                      )}
                      {item.status === "duplicate" && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                          <CopyCheck className="h-3 w-3" />
                          Duplicate skipped
                        </span>
                      )}
                      {item.status === "failed" && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700">
                          <AlertCircle className="h-3 w-3" />
                          Failed
                        </span>
                      )}

                      {!batchRunning &&
                        (item.status === "pending" ||
                          item.status === "failed") && (
                          <button
                            type="button"
                            onClick={() => removeQueueItem(item.localId)}
                            aria-label={`Remove ${item.file.name}`}
                            className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-red-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {batchRunning && totalBatchItems > 1 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-600">
                <span>
                  {batchStageText ||
                    `Uploading ${Math.min(
                      completedInCurrentBatch + 1,
                      totalBatchItems
                    )} of ${totalBatchItems} files...`}
                </span>
                <span>
                  {Math.round((completedInCurrentBatch / totalBatchItems) * 100)}%
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full bg-emerald-600 transition-all duration-200"
                  style={{
                    width: `${Math.round(
                      (completedInCurrentBatch / totalBatchItems) * 100
                    )}%`,
                  }}
                />
              </div>
            </div>
          )}

          {batchError && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
              {batchError}
            </div>
          )}

          {batchDoneSummary && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900">
              Batch complete: {batchDoneSummary.uploaded} uploaded,{" "}
              {batchDoneSummary.duplicates} duplicate
              {batchDoneSummary.duplicates === 1 ? "" : "s"} skipped,{" "}
              {batchDoneSummary.failed} failed.
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={handleCloseModal}
              disabled={batchRunning}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={
                batchRunning ||
                pendingOrRetryCount === 0 ||
                folderOptions.length === 0
              }
              className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {submitLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
