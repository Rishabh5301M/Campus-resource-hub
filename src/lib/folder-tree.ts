export interface DriveFolderItem {
  id: string;
  name: string;
  parentId: string | null;
  rootFolderId: string;
  path: string;
}

export interface DriveAccountSection {
  name: string;
  rootFolderIds: string[];
  lastSyncedAt: string | null;
  lastError: string | null;
  folders: DriveFolderItem[];
}

export interface FolderTreeNode {
  key: string; // `${accountName}:::${id}`
  accountName: string;
  id: string;
  name: string;
  parentId: string | null;
  rootFolderId: string;
  path: string;
  children: FolderTreeNode[];
}

export function buildFolderTree(accounts: DriveAccountSection[]): {
  roots: FolderTreeNode[];
  flatOptions: FolderTreeNode[];
} {
  const nodeMap = new Map<string, FolderTreeNode>();
  const pathMap = new Map<string, FolderTreeNode>();
  const flatOptions: FolderTreeNode[] = [];

  for (const acc of accounts) {
    for (const folder of acc.folders || []) {
      const key = `${acc.name}:::${folder.id}`;
      const normalizedPath = (folder.path || folder.name || "").trim();
      const node: FolderTreeNode = {
        key,
        accountName: acc.name,
        id: folder.id,
        name: folder.name,
        parentId: folder.parentId || null,
        rootFolderId: folder.rootFolderId,
        path: normalizedPath,
        children: [],
      };
      nodeMap.set(key, node);
      if (normalizedPath) {
        pathMap.set(`${acc.name}:::${normalizedPath}`, node);
      }
      flatOptions.push(node);
    }
  }

  const roots: FolderTreeNode[] = [];

  for (const node of flatOptions) {
    let parent: FolderTreeNode | undefined;

    if (node.parentId && node.parentId !== node.id) {
      parent = nodeMap.get(`${node.accountName}:::${node.parentId}`);
    }

    if (!parent && node.path.includes(" / ")) {
      const segments = node.path.split(" / ");
      segments.pop();
      while (segments.length > 0 && !parent) {
        const candidatePath = segments.join(" / ");
        const candidate = pathMap.get(`${node.accountName}:::${candidatePath}`);
        if (candidate && candidate.key !== node.key) {
          parent = candidate;
          break;
        }
        segments.pop();
      }
    }

    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortNodes = (list: FolderTreeNode[], seen = new Set<string>()) => {
    list.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
    );
    for (const item of list) {
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      if (item.children.length > 0) {
        sortNodes(item.children, seen);
      }
    }
  };

  sortNodes(roots);
  flatOptions.sort((a, b) =>
    a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: "base" })
  );

  return { roots, flatOptions };
}
