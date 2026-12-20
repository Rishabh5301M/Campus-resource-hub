"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  Search,
  X,
} from "lucide-react";
import type { FolderTreeNode } from "@/lib/folder-tree";

interface FilteredPickerNode {
  node: FolderTreeNode;
  children: FilteredPickerNode[];
  autoExpand: boolean;
}

function matchesSearchTokens(text: string, tokens: string[]): boolean {
  const lower = text.toLowerCase();
  return tokens.every((token) => lower.includes(token));
}

function mapAllChildren(nodes: FolderTreeNode[]): FilteredPickerNode[] {
  return nodes.map((node) => ({
    node,
    children: mapAllChildren(node.children),
    autoExpand: false,
  }));
}

/**
 * Filters the folder tree for search mode:
 * - Matching folders are kept along with ALL of their subfolders underneath.
 * - Ancestors leading to matching folders are kept and auto-expanded.
 * - Matching parent folders themselves are auto-expanded to reveal their subfolders.
 * - Non-matching branches are hidden.
 */
function filterTreeForPicker(
  nodes: FolderTreeNode[],
  tokens: string[]
): FilteredPickerNode[] {
  const results: FilteredPickerNode[] = [];

  for (const node of nodes) {
    const selfMatches =
      matchesSearchTokens(node.name, tokens) ||
      matchesSearchTokens(node.path, tokens);

    if (selfMatches) {
      results.push({
        node,
        children: mapAllChildren(node.children),
        autoExpand: node.children.length > 0,
      });
      continue;
    }

    const matchingChildren = filterTreeForPicker(node.children, tokens);
    if (matchingChildren.length > 0) {
      results.push({
        node,
        children: matchingChildren,
        autoExpand: true,
      });
    }
  }

  return results;
}

interface FolderTreeSelectProps {
  roots: FolderTreeNode[];
  flatOptions: FolderTreeNode[];
  value: string; // `${accountName}:::${id}`
  onChange: (nextKey: string) => void;
}

export default function FolderTreeSelect({
  roots,
  flatOptions,
  value,
  onChange,
}: FolderTreeSelectProps) {
  const [open, setOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());

  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const selectedNode = useMemo(
    () => flatOptions.find((f) => f.key === value) || null,
    [flatOptions, value]
  );

  // Focus search input when popover opens
  useEffect(() => {
    if (open) {
      const id = requestAnimationFrame(() => {
        searchInputRef.current?.focus();
      });
      return () => cancelAnimationFrame(id);
    }
  }, [open]);

  // Close on outside click or Escape
  useEffect(() => {
    if (!open) return;

    function handleMouseDown(e: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
      }
    }

    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const searchTokens = useMemo(
    () =>
      searchQuery
        .trim()
        .toLowerCase()
        .split(/[\s/]+/)
        .filter(Boolean),
    [searchQuery]
  );

  const isSearching = searchTokens.length > 0;

  const visibleNodes = useMemo<FilteredPickerNode[]>(() => {
    if (!isSearching) {
      return roots.map((node) => ({
        node,
        children: mapAllChildren(node.children),
        autoExpand: false,
      }));
    }
    return filterTreeForPicker(roots, searchTokens);
  }, [roots, isSearching, searchTokens]);

  function toggleExpandOnly(key: string) {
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

  function handleRowClick(item: FilteredPickerNode) {
    const hasChildren = item.children.length > 0;
    onChange(item.node.key);

    if (hasChildren) {
      // Expand/collapse parent folder while updating selection
      setExpandedKeys((prev) => {
        const next = new Set(prev);
        if (next.has(item.node.key)) {
          next.delete(item.node.key);
        } else {
          next.add(item.node.key);
        }
        return next;
      });
    } else {
      // Leaf subfolder: select full path and close popover
      setOpen(false);
    }
  }

  function handleConfirmFolder(key: string) {
    onChange(key);
    setOpen(false);
  }

  function handleClearSearch() {
    setSearchQuery("");
    setExpandedKeys(new Set());
    searchInputRef.current?.focus();
  }

  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (isSearching && visibleNodes.length > 0) {
      // Find first deepest matching node or first matching node
      const firstMatch = visibleNodes[0];
      let target = firstMatch;
      while (
        target.autoExpand &&
        target.children.length > 0 &&
        !matchesSearchTokens(target.node.name, searchTokens) &&
        !matchesSearchTokens(target.node.path, searchTokens)
      ) {
        target = target.children[0];
      }
      onChange(target.node.key);
      setOpen(false);
    } else if (selectedNode) {
      setOpen(false);
    }
  }

  function renderTreeNode(item: FilteredPickerNode, depth = 0): React.ReactNode {
    const hasChildren = item.children.length > 0;
    const isSelected = item.node.key === value;
    const isExpanded =
      hasChildren && (item.autoExpand || expandedKeys.has(item.node.key));

    return (
      <div key={item.node.key}>
        <div
          className={`group flex items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-sm transition ${
            isSelected
              ? "bg-emerald-50 text-emerald-900 font-semibold"
              : "text-slate-700 hover:bg-slate-100"
          }`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            {hasChildren ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleExpandOnly(item.node.key);
                }}
                aria-label={isExpanded ? "Collapse folder" : "Expand folder"}
                className="rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
              >
                {isExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
            ) : (
              <span className="w-4 shrink-0" />
            )}

            <button
              type="button"
              onClick={() => handleRowClick(item)}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              {isExpanded ? (
                <FolderOpen className="h-4 w-4 shrink-0 text-amber-500" />
              ) : (
                <Folder className="h-4 w-4 shrink-0 text-amber-500" />
              )}
              <span className="truncate">{item.node.name}</span>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {hasChildren && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleConfirmFolder(item.node.key);
                }}
                className={`rounded-md px-2 py-0.5 text-[11px] font-semibold transition ${
                  isSelected
                    ? "bg-emerald-600 text-white"
                    : "bg-slate-200/70 text-slate-700 opacity-0 group-hover:opacity-100 hover:bg-emerald-600 hover:text-white"
                }`}
              >
                Select
              </button>
            )}
            {isSelected && (
              <Check className="h-4 w-4 shrink-0 text-emerald-600" />
            )}
          </div>
        </div>

        {hasChildren && isExpanded && (
          <div className="ml-3.5 border-l border-slate-200 pl-2.5 mt-0.5 space-y-0.5">
            {item.children.map((child) => renderTreeNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative mt-1">
      {/* Trigger Button */}
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        disabled={flatOptions.length === 0}
        aria-expanded={open}
        aria-haspopup="listbox"
        className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 text-left text-sm text-slate-900 shadow-sm transition hover:border-slate-400 focus:border-emerald-600 focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Folder className="h-4 w-4 shrink-0 text-amber-500" />
          <span className="truncate">
            {selectedNode ? selectedNode.path : "Select destination folder..."}
          </span>
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {/* Dropdown Popover */}
      {open && (
        <div className="absolute left-0 right-0 z-50 mt-1.5 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
          {/* Search Bar */}
          <div className="border-b border-slate-100 p-2 bg-slate-50/70">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder="Type folder name, e.g. ECL, PYQ..."
                className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label="Clear folder search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Scrollable Folder Tree */}
          <div className="max-h-64 overflow-y-auto p-2 space-y-0.5">
            {visibleNodes.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                No folders matched &ldquo;{searchQuery.trim()}&rdquo;.
              </p>
            ) : (
              visibleNodes.map((node) => renderTreeNode(node, 0))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
