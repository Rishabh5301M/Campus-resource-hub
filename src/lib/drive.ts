import { Readable } from "node:stream";
import { google, type drive_v3 } from "googleapis";
import { getEnv, type DriveAccountConfig } from "./env";
import { query } from "./db";

const FOLDER_MIME = "application/vnd.google-apps.folder";

export class DriveStorageFullError extends Error {
  constructor(message = "Uploads are temporarily unavailable") {
    super(message);
    this.name = "DriveStorageFullError";
  }
}

export function isDriveStorageFullError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const anyErr = err as {
    code?: number;
    status?: number;
    message?: string;
    errors?: Array<{ reason?: string; message?: string }>;
    response?: {
      status?: number;
      data?: {
        error?: {
          code?: number;
          message?: string;
          errors?: Array<{ reason?: string; message?: string }>;
        };
      };
    };
  };

  const status = anyErr.status || anyErr.code || anyErr.response?.status;
  const reasons = [
    ...(anyErr.errors || []),
    ...(anyErr.response?.data?.error?.errors || []),
  ].map((e) => (e.reason || "").toLowerCase());

  if (
    reasons.some(
      (r) =>
        r === "storagequotaexceeded" ||
        r === "quotaexceeded" ||
        r === "teamdrivefilestoragequotaexceeded"
    )
  ) {
    return true;
  }

  const msg = (
    anyErr.message ||
    anyErr.response?.data?.error?.message ||
    ""
  ).toLowerCase();

  return (
    status === 507 ||
    msg.includes("storage quota has been exceeded") ||
    msg.includes("drive storage quota")
  );
}

interface CachedDriveAuth {
  oauth2Client: InstanceType<typeof google.auth.OAuth2>;
  accessToken: string | null;
  expiryDate: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __resourceHubDriveAuthCache: Map<string, CachedDriveAuth> | undefined;
}

function getDriveAuthCache(): Map<string, CachedDriveAuth> {
  if (!globalThis.__resourceHubDriveAuthCache) {
    globalThis.__resourceHubDriveAuthCache = new Map();
  }
  return globalThis.__resourceHubDriveAuthCache;
}

/**
 * Creates (or reuses) an authenticated Google Drive v3 client using the owner's
 * OAuth refresh token (never a service account), caching the short-lived access
 * token and its expiry timestamp in server memory across requests.
 */
export function getDriveClientForAccount(
  account: DriveAccountConfig
): drive_v3.Drive {
  const env = getEnv();
  if (!env.googleClientId || !env.googleClientSecret) {
    throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured");
  }

  const cache = getDriveAuthCache();
  const cacheKey = `${account.name}:::${account.refreshToken}`;
  let cached = cache.get(cacheKey);

  if (!cached) {
    const oauth2Client = new google.auth.OAuth2(
      env.googleClientId,
      env.googleClientSecret
    );
    oauth2Client.setCredentials({
      refresh_token: account.refreshToken,
    });

    const entry: CachedDriveAuth = {
      oauth2Client,
      accessToken: null,
      expiryDate: 0,
    };

    oauth2Client.on("tokens", (tokens) => {
      if (tokens.access_token) {
        entry.accessToken = tokens.access_token;
        entry.expiryDate = tokens.expiry_date || Date.now() + 3500 * 1000;
        oauth2Client.setCredentials({
          refresh_token: account.refreshToken,
          access_token: entry.accessToken,
          expiry_date: entry.expiryDate,
        });
      }
    });

    cache.set(cacheKey, entry);
    cached = entry;
  } else if (
    cached.accessToken &&
    cached.expiryDate > Date.now() + 60_000
  ) {
    cached.oauth2Client.setCredentials({
      refresh_token: account.refreshToken,
      access_token: cached.accessToken,
      expiry_date: cached.expiryDate,
    });
  }

  return google.drive({ version: "v3", auth: cached.oauth2Client });
}

export function findDriveAccount(accountName: string): DriveAccountConfig {
  const { driveAccounts } = getEnv();
  const account = driveAccounts.find((a) => a.name === accountName);
  if (!account) {
    throw new Error(`Unknown Drive account: ${accountName}`);
  }
  return account;
}

/**
 * Verifies that a target folder belongs to the specified Drive account (either
 * one of its configured rootFolderIds or a synced subfolder under them).
 */
export async function assertValidTargetFolder(
  accountName: string,
  folderId: string
): Promise<{ account: DriveAccountConfig; rootFolderId: string }> {
  const account = findDriveAccount(accountName);
  if (account.rootFolderIds.includes(folderId)) {
    return { account, rootFolderId: folderId };
  }

  const existing = await query<{ root_folder_id: string }>(
    `SELECT root_folder_id
     FROM drive_folders
     WHERE account_name = $1 AND drive_folder_id = $2 AND is_deleted = FALSE
     LIMIT 1`,
    [accountName, folderId]
  );

  if (existing.rows.length > 0) {
    return { account, rootFolderId: existing.rows[0].root_folder_id };
  }

  throw new Error(
    `Folder ${folderId} is not a configured folder under account "${accountName}"`
  );
}

export interface EnsuredFolderDTO {
  id: string;
  name: string;
  parentId: string | null;
  rootFolderId: string;
  path: string;
}

/**
 * Ensures every relative subfolder path (e.g. ["PHYSICS", "PHYSICS/PYQ"])
 * exists under `destinationFolderId` in both Google Drive and Supabase.
 * Reuses existing folders instead of creating duplicates.
 */
export async function ensureNestedFolders(params: {
  accountName: string;
  destinationFolderId: string;
  relativePaths: string[];
}): Promise<{
  pathMap: Record<string, string>;
  createdFolders: EnsuredFolderDTO[];
}> {
  const { account, rootFolderId } = await assertValidTargetFolder(
    params.accountName,
    params.destinationFolderId
  );
  const drive = getDriveClientForAccount(account);

  // Normalize and collect all unique prefix paths sorted by depth
  const uniquePathsSet = new Set<string>();
  for (const raw of params.relativePaths) {
    const segments = raw
      .split(/[\\/]/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== "." && s !== "..");
    for (let i = 1; i <= segments.length; i++) {
      uniquePathsSet.add(segments.slice(0, i).join("/"));
    }
  }

  const sortedPaths = Array.from(uniquePathsSet).sort(
    (a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b)
  );

  if (sortedPaths.length === 0) {
    return { pathMap: {}, createdFolders: [] };
  }

  // Load existing folders under this rootFolderId from Supabase
  const existingRows = await query<{
    drive_folder_id: string;
    name: string;
    parent_drive_id: string | null;
    folder_path: string;
  }>(
    `SELECT drive_folder_id, name, parent_drive_id, folder_path
     FROM drive_folders
     WHERE account_name = $1 AND root_folder_id = $2 AND is_deleted = FALSE`,
    [account.name, rootFolderId]
  );

  const byParentAndName = new Map<string, string>();
  const pathById = new Map<string, string>();

  for (const row of existingRows.rows) {
    pathById.set(row.drive_folder_id, row.folder_path || row.name);
    if (row.parent_drive_id) {
      byParentAndName.set(
        `${row.parent_drive_id}:::${row.name.trim().toLowerCase()}`,
        row.drive_folder_id
      );
    }
  }

  // If destinationFolderId is a root folder not yet in drive_folders, fetch its name once
  let baseFolderPath = pathById.get(params.destinationFolderId);
  if (!baseFolderPath) {
    const rootMeta = await drive.files.get({
      fileId: params.destinationFolderId,
      fields: "id, name",
      supportsAllDrives: false,
    });
    baseFolderPath = rootMeta.data.name || params.destinationFolderId;
    await upsertFolder({
      accountName: account.name,
      driveFolderId: params.destinationFolderId,
      name: baseFolderPath,
      parentDriveId: null,
      rootFolderId,
      folderPath: baseFolderPath,
    });
    pathById.set(params.destinationFolderId, baseFolderPath);
  }

  // Cache of live Drive child folders per parentId (populated lazily if missing from DB)
  const driveChildrenFetched = new Set<string>();
  const pathMap: Record<string, string> = {};
  const createdFolders: EnsuredFolderDTO[] = [];

  for (const relPath of sortedPaths) {
    const segments = relPath.split("/");
    const folderName = segments[segments.length - 1];
    const parentRelPath = segments.slice(0, -1).join("/");
    const parentId = parentRelPath
      ? pathMap[parentRelPath]
      : params.destinationFolderId;

    const lookupKey = `${parentId}:::${folderName.toLowerCase()}`;
    let folderId = byParentAndName.get(lookupKey);

    // Check live Drive children once for this parent if not found in DB cache
    if (!folderId && !driveChildrenFetched.has(parentId)) {
      driveChildrenFetched.add(parentId);
      let pageToken: string | undefined;
      do {
        const listResp = await drive.files.list({
          q: `'${parentId}' in parents and mimeType = '${FOLDER_MIME}' and trashed = false`,
          pageSize: 100,
          pageToken,
          fields: "nextPageToken, files(id, name)",
          supportsAllDrives: false,
          includeItemsFromAllDrives: false,
        });
        for (const f of listResp.data.files || []) {
          if (!f.id || !f.name) continue;
          const k = `${parentId}:::${f.name.trim().toLowerCase()}`;
          if (!byParentAndName.has(k)) {
            byParentAndName.set(k, f.id);
            const parentFullPath = pathById.get(parentId) || baseFolderPath;
            const fullPath = `${parentFullPath} / ${f.name}`;
            pathById.set(f.id, fullPath);
            await upsertFolder({
              accountName: account.name,
              driveFolderId: f.id,
              name: f.name,
              parentDriveId: parentId,
              rootFolderId,
              folderPath: fullPath,
            });
            createdFolders.push({
              id: f.id,
              name: f.name,
              parentId,
              rootFolderId,
              path: fullPath,
            });
          }
        }
        pageToken = listResp.data.nextPageToken || undefined;
      } while (pageToken);

      folderId = byParentAndName.get(lookupKey);
    }

    // Still not found -> create in Google Drive and insert into Supabase
    if (!folderId) {
      const created = await drive.files.create({
        requestBody: {
          name: folderName,
          mimeType: FOLDER_MIME,
          parents: [parentId],
        },
        fields: "id, name",
        supportsAllDrives: false,
      });

      if (!created.data.id) {
        throw new Error(`Failed to create Drive folder "${folderName}"`);
      }

      folderId = created.data.id;
      const createdName = created.data.name || folderName;
      const parentFullPath = pathById.get(parentId) || baseFolderPath;
      const fullPath = `${parentFullPath} / ${createdName}`;

      await upsertFolder({
        accountName: account.name,
        driveFolderId: folderId,
        name: createdName,
        parentDriveId: parentId,
        rootFolderId,
        folderPath: fullPath,
      });

      byParentAndName.set(lookupKey, folderId);
      pathById.set(folderId, fullPath);
      createdFolders.push({
        id: folderId,
        name: createdName,
        parentId,
        rootFolderId,
        path: fullPath,
      });
    }

    pathMap[relPath] = folderId;
  }

  return { pathMap, createdFolders };
}

/**
 * Uploads raw unmodified file bytes directly to the chosen Drive account & folder.
 * No compression or image-to-PDF conversion is performed.
 */
export async function uploadFileToDrive(params: {
  accountName: string;
  folderId: string;
  rootFolderId?: string;
  fileName: string;
  mimeType: string;
  buffer: Buffer;
}) {
  const account = params.rootFolderId
    ? findDriveAccount(params.accountName)
    : (await assertValidTargetFolder(params.accountName, params.folderId)).account;
  const rootFolderId =
    params.rootFolderId ||
    (await assertValidTargetFolder(params.accountName, params.folderId))
      .rootFolderId;
  const drive = getDriveClientForAccount(account);

  try {
    const res = await drive.files.create({
      requestBody: {
        name: params.fileName,
        parents: [params.folderId],
      },
      media: {
        mimeType: params.mimeType,
        body: Readable.from(params.buffer),
      },
      fields: "id, name, size, mimeType, md5Checksum, modifiedTime",
      supportsAllDrives: false,
    });

    const created = res.data;
    if (!created.id) {
      throw new Error("Drive API returned no file ID after upload");
    }

    return {
      accountName: account.name,
      rootFolderId,
      driveFileId: created.id,
      fileName: created.name || params.fileName,
      mimeType: created.mimeType || params.mimeType,
      sizeBytes: Number(created.size || params.buffer.byteLength),
      md5Checksum: created.md5Checksum || null,
      modifiedTime: created.modifiedTime || new Date().toISOString(),
    };
  } catch (err) {
    if (isDriveStorageFullError(err)) {
      console.error("[ADMIN ALERT] Google Drive storage quota full", {
        accountName: account.name,
        folderId: params.folderId,
        fileName: params.fileName,
        error: err instanceof Error ? err.message : String(err),
      });
      throw new DriveStorageFullError("Uploads are temporarily unavailable");
    }
    throw err;
  }
}

export async function downloadDriveFileStream(params: {
  accountName: string;
  driveFileId: string;
}) {
  const account = findDriveAccount(params.accountName);
  const drive = getDriveClientForAccount(account);
  const res = await drive.files.get(
    {
      fileId: params.driveFileId,
      alt: "media",
      supportsAllDrives: false,
    },
    { responseType: "stream" }
  );
  return res.data;
}

export async function downloadDriveFileBuffer(params: {
  accountName: string;
  driveFileId: string;
}): Promise<Buffer> {
  const account = findDriveAccount(params.accountName);
  const drive = getDriveClientForAccount(account);
  const res = await drive.files.get(
    {
      fileId: params.driveFileId,
      alt: "media",
      supportsAllDrives: false,
    },
    { responseType: "arraybuffer" }
  );
  return Buffer.from(res.data as ArrayBuffer);
}

/**
 * Renames a file in Google Drive via files.update and returns the updated metadata.
 */
export async function renameDriveFile(params: {
  accountName: string;
  driveFileId: string;
  newName: string;
}): Promise<{ name: string; modifiedTime: string }> {
  const account = findDriveAccount(params.accountName);
  const drive = getDriveClientForAccount(account);
  const res = await drive.files.update({
    fileId: params.driveFileId,
    requestBody: { name: params.newName },
    fields: "id, name, modifiedTime",
    supportsAllDrives: false,
  });

  return {
    name: res.data.name || params.newName,
    modifiedTime: res.data.modifiedTime || new Date().toISOString(),
  };
}

/**
 * Moves a file to Google Drive Trash via files.update.
 * If the file is already missing (404) in Drive, logs and completes cleanly.
 */
export async function trashDriveFile(params: {
  accountName: string;
  driveFileId: string;
}): Promise<void> {
  const account = findDriveAccount(params.accountName);
  const drive = getDriveClientForAccount(account);
  try {
    await drive.files.update({
      fileId: params.driveFileId,
      requestBody: { trashed: true },
      supportsAllDrives: false,
    });
  } catch (err) {
    const status =
      (err as { status?: number; code?: number; response?: { status?: number } })
        ?.status ||
      (err as { code?: number })?.code ||
      (err as { response?: { status?: number } })?.response?.status;
    if (status === 404) {
      console.warn("[DRIVE_DELETE] File already missing in Drive (404)", {
        accountName: params.accountName,
        driveFileId: params.driveFileId,
      });
      return;
    }
    throw err;
  }
}

/**
 * Restores a file or folder from Google Drive Trash via files.update.
 */
export async function untrashDriveFile(params: {
  accountName: string;
  driveFileId: string;
}): Promise<void> {
  const account = findDriveAccount(params.accountName);
  const drive = getDriveClientForAccount(account);
  await drive.files.update({
    fileId: params.driveFileId,
    requestBody: { trashed: false },
    supportsAllDrives: false,
  });
}

/**
 * Permanently deletes a file or folder from Google Drive via files.delete.
 * Tolerates 404 if the item has already been purged from Drive Trash.
 */
export async function permanentlyDeleteDriveFile(params: {
  accountName: string;
  driveFileId: string;
}): Promise<void> {
  const account = findDriveAccount(params.accountName);
  const drive = getDriveClientForAccount(account);
  try {
    await drive.files.delete({
      fileId: params.driveFileId,
      supportsAllDrives: false,
    });
  } catch (err) {
    const status =
      (err as { status?: number; code?: number; response?: { status?: number } })
        ?.status ||
      (err as { code?: number })?.code ||
      (err as { response?: { status?: number } })?.response?.status;
    if (status === 404) {
      console.warn("[DRIVE_PURGE] File already purged from Drive (404)", {
        accountName: params.accountName,
        driveFileId: params.driveFileId,
      });
      return;
    }
    throw err;
  }
}

export interface DriveAccountHealthStatus {
  name: string;
  rootFolderCount: number;
  tokenValid: boolean;
  expiresAt: string | null;
  expiryWarning: string | null;
  driveUserEmail: string | null;
  storageLimitBytes: number | null;
  storageUsageBytes: number | null;
  error: string | null;
}

/**
 * Verifies the owner OAuth refresh token for a Drive account by exchanging/using
 * an access token and probing Drive `about.get`.
 */
export async function checkDriveAccountHealth(
  account: DriveAccountConfig
): Promise<DriveAccountHealthStatus> {
  try {
    const drive = getDriveClientForAccount(account);
    const cache = getDriveAuthCache();
    const cacheKey = `${account.name}:::${account.refreshToken}`;
    const entry = cache.get(cacheKey);

    if (entry) {
      await entry.oauth2Client.getAccessToken();
    }

    const about = await drive.about.get({
      fields: "user(emailAddress),storageQuota(limit,usage,usageInDrive)",
    });

    const expiryMs = entry?.expiryDate || entry?.oauth2Client.credentials.expiry_date || 0;
    const expiresAt = expiryMs > 0 ? new Date(expiryMs).toISOString() : null;
    const msUntilExpiry = expiryMs > 0 ? expiryMs - Date.now() : null;
    const expiryWarning =
      msUntilExpiry !== null && msUntilExpiry < 5 * 60_000
        ? "Access token expiring soon (auto-refreshing via refresh token)."
        : null;

    const limitRaw = Number(about.data.storageQuota?.limit || 0);
    const usageRaw = Number(
      about.data.storageQuota?.usage ||
        about.data.storageQuota?.usageInDrive ||
        0
    );

    return {
      name: account.name,
      rootFolderCount: account.rootFolderIds.length,
      tokenValid: true,
      expiresAt,
      expiryWarning,
      driveUserEmail: about.data.user?.emailAddress || null,
      storageLimitBytes: limitRaw > 0 ? limitRaw : null,
      storageUsageBytes: usageRaw >= 0 ? usageRaw : null,
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isInvalidGrant = message.toLowerCase().includes("invalid_grant");
    return {
      name: account.name,
      rootFolderCount: account.rootFolderIds.length,
      tokenValid: false,
      expiresAt: null,
      expiryWarning: isInvalidGrant
        ? "Refresh token expired or revoked (check OAuth Consent Screen = In production & re-run npm run drive:auth)."
        : "OAuth token check failed.",
      driveUserEmail: null,
      storageLimitBytes: null,
      storageUsageBytes: null,
      error: message,
    };
  }
}

interface FolderMeta {
  id: string;
  name: string;
  parents: string[];
  trashed: boolean;
  mimeType: string;
}

/**
 * Resolves whether a file/folder's ancestor chain includes one of the account's
 * configured rootFolderIds. Walks up Drive parents (using cache + DB + Drive API)
 * and prevents cycles.
 */
async function resolveRootAncestor(
  drive: drive_v3.Drive,
  account: DriveAccountConfig,
  fileId: string,
  initialParents: string[],
  cache: Map<string, FolderMeta | null>
): Promise<{ rootFolderId: string; pathSegments: string[] } | null> {
  const rootSet = new Set(account.rootFolderIds);

  if (rootSet.has(fileId)) {
    return { rootFolderId: fileId, pathSegments: [] };
  }

  const visited = new Set<string>([fileId]);
  let queue: Array<{ folderId: string; trail: string[] }> = initialParents.map(
    (p) => ({ folderId: p, trail: [] })
  );

  while (queue.length > 0) {
    const nextQueue: Array<{ folderId: string; trail: string[] }> = [];

    for (const item of queue) {
      if (visited.has(item.folderId)) continue;
      visited.add(item.folderId);

      let meta = cache.get(item.folderId);
      if (meta === undefined) {
        const dbRow = await query<{
          name: string;
          parent_drive_id: string | null;
          is_deleted: boolean;
        }>(
          `SELECT name, parent_drive_id, is_deleted
           FROM drive_folders
           WHERE account_name = $1 AND drive_folder_id = $2
           LIMIT 1`,
          [account.name, item.folderId]
        );

        if (dbRow.rows.length > 0 && !dbRow.rows[0].is_deleted) {
          meta = {
            id: item.folderId,
            name: dbRow.rows[0].name,
            parents: dbRow.rows[0].parent_drive_id
              ? [dbRow.rows[0].parent_drive_id]
              : [],
            trashed: false,
            mimeType: FOLDER_MIME,
          };
          cache.set(item.folderId, meta);
        } else {
          try {
            const resp = await drive.files.get({
              fileId: item.folderId,
              fields: "id, name, parents, trashed, mimeType",
              supportsAllDrives: false,
            });
            meta = resp.data.id
              ? {
                  id: resp.data.id,
                  name: resp.data.name || item.folderId,
                  parents: resp.data.parents || [],
                  trashed: Boolean(resp.data.trashed),
                  mimeType: resp.data.mimeType || FOLDER_MIME,
                }
              : null;
          } catch {
            meta = null;
          }
          cache.set(item.folderId, meta);
        }
      }

      if (!meta || meta.trashed) continue;

      const updatedTrail = [meta.name, ...item.trail];
      if (rootSet.has(item.folderId)) {
        return { rootFolderId: item.folderId, pathSegments: updatedTrail };
      }

      for (const p of meta.parents) {
        nextQueue.push({ folderId: p, trail: updatedTrail });
      }
    }

    queue = nextQueue;
  }

  return null;
}

async function upsertFolder(params: {
  accountName: string;
  driveFolderId: string;
  name: string;
  parentDriveId: string | null;
  rootFolderId: string;
  folderPath: string;
}) {
  await query(
    `INSERT INTO drive_folders (
       account_name, drive_folder_id, name, parent_drive_id, root_folder_id, folder_path, is_deleted, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, FALSE, NOW())
     ON CONFLICT (account_name, drive_folder_id) DO UPDATE
       SET name = EXCLUDED.name,
           parent_drive_id = EXCLUDED.parent_drive_id,
           root_folder_id = EXCLUDED.root_folder_id,
           folder_path = EXCLUDED.folder_path,
           is_deleted = FALSE,
           deleted_at = NULL,
           deleted_by_user_id = NULL,
           updated_at = NOW()`,
    [
      params.accountName,
      params.driveFolderId,
      params.name,
      params.parentDriveId,
      params.rootFolderId,
      params.folderPath,
    ]
  );
}

interface SyncedFileInput {
  account: DriveAccountConfig;
  rootFolderId: string;
  parentDriveId: string;
  file: drive_v3.Schema$File;
}

/**
 * Indexes ONLY file metadata (Drive ID, title, file name, MIME type, size,
 * MD5 checksum, folder parent/root, webViewLink, modified timestamp) without
 * downloading file contents or extracting/embedding PDF text.
 */
async function upsertSyncedFilesBatch(items: SyncedFileInput[]) {
  const deduped = new Map<string, SyncedFileInput>();
  for (const item of items) {
    if (!item.file.id) continue;
    deduped.set(`${item.account.name}\0${item.file.id}`, item);
  }
  if (deduped.size === 0) return;

  const accountNames: string[] = [];
  const driveFileIds: string[] = [];
  const rootFolderIds: string[] = [];
  const parentDriveIds: string[] = [];
  const titles: string[] = [];
  const fileNames: string[] = [];
  const mimeTypes: string[] = [];
  const sizeBytesList: number[] = [];
  const md5Checksums: (string | null)[] = [];
  const webViewLinks: (string | null)[] = [];
  const modifiedAts: (string | null)[] = [];

  for (const item of deduped.values()) {
    const fileId = item.file.id!;
    const fileName = item.file.name || "Untitled";
    const title = fileName.replace(/\.[^/.]+$/, "");
    const mimeType = item.file.mimeType || "application/octet-stream";
    const sizeBytes = Number(item.file.size || 0);
    const md5Checksum = item.file.md5Checksum?.trim() || null;
    const modifiedIso = item.file.modifiedTime
      ? new Date(item.file.modifiedTime).toISOString()
      : null;

    accountNames.push(item.account.name);
    driveFileIds.push(fileId);
    rootFolderIds.push(item.rootFolderId);
    parentDriveIds.push(item.parentDriveId);
    titles.push(title);
    fileNames.push(fileName);
    mimeTypes.push(mimeType);
    sizeBytesList.push(sizeBytes);
    md5Checksums.push(md5Checksum);
    webViewLinks.push(item.file.webViewLink || null);
    modifiedAts.push(modifiedIso);
  }

  await query(
    `INSERT INTO resources (
       account_name, drive_file_id, root_folder_id, parent_drive_id,
       title, file_name, mime_type, size_bytes, md5_checksum, web_view_link,
       extracted_text, is_deleted, drive_modified_at, updated_at
     )
     SELECT
       account_name, drive_file_id, root_folder_id, parent_drive_id,
       title, file_name, mime_type, size_bytes, md5_checksum, web_view_link,
       '', FALSE, drive_modified_at, NOW()
     FROM UNNEST(
       $1::text[], $2::text[], $3::text[], $4::text[],
       $5::text[], $6::text[], $7::text[], $8::bigint[],
       $9::text[], $10::text[], $11::timestamptz[]
     ) AS t(
       account_name, drive_file_id, root_folder_id, parent_drive_id,
       title, file_name, mime_type, size_bytes, md5_checksum, web_view_link, drive_modified_at
     )
     ON CONFLICT (account_name, drive_file_id) DO UPDATE
       SET root_folder_id = EXCLUDED.root_folder_id,
           parent_drive_id = EXCLUDED.parent_drive_id,
           title = EXCLUDED.title,
           file_name = EXCLUDED.file_name,
           mime_type = EXCLUDED.mime_type,
           size_bytes = EXCLUDED.size_bytes,
           md5_checksum = COALESCE(EXCLUDED.md5_checksum, resources.md5_checksum),
           web_view_link = EXCLUDED.web_view_link,
           is_deleted = FALSE,
           deleted_at = NULL,
           deleted_by_user_id = NULL,
           drive_modified_at = EXCLUDED.drive_modified_at,
           updated_at = NOW()`,
    [
      accountNames,
      driveFileIds,
      rootFolderIds,
      parentDriveIds,
      titles,
      fileNames,
      mimeTypes,
      sizeBytesList,
      md5Checksums,
      webViewLinks,
      modifiedAts,
    ]
  );
}

/**
 * Checks incoming Drive files against Supabase `md5_checksum` (and the current
 * sync run map). Any file whose MD5 matches an existing record under a different
 * `drive_file_id` is skipped in Supabase and moved to Google Drive Trash.
 */
async function syncUniqueAndUpsertFiles(
  drive: drive_v3.Drive,
  items: SyncedFileInput[],
  seenMd5ToDriveId: Map<string, string>
): Promise<{ upserted: number; duplicatesTrashed: number }> {
  if (items.length === 0) return { upserted: 0, duplicatesTrashed: 0 };

  const uncachedMd5s = Array.from(
    new Set(
      items
        .map((i) => i.file.md5Checksum?.trim())
        .filter((m): m is string => Boolean(m) && !seenMd5ToDriveId.has(m!))
    )
  );

  if (uncachedMd5s.length > 0) {
    const existingRows = await query<{
      md5_checksum: string;
      drive_file_id: string;
    }>(
      `SELECT md5_checksum, drive_file_id
       FROM resources
       WHERE md5_checksum = ANY($1::text[]) AND is_deleted = FALSE`,
      [uncachedMd5s]
    );
    for (const row of existingRows.rows) {
      if (!seenMd5ToDriveId.has(row.md5_checksum)) {
        seenMd5ToDriveId.set(row.md5_checksum, row.drive_file_id);
      }
    }
  }

  const uniqueItems: SyncedFileInput[] = [];
  let duplicatesTrashed = 0;

  for (const item of items) {
    const fileId = item.file.id;
    if (!fileId) continue;

    const md5 = item.file.md5Checksum?.trim() || null;
    if (md5) {
      const existingDriveId = seenMd5ToDriveId.get(md5);
      if (existingDriveId && existingDriveId !== fileId) {
        try {
          await drive.files.update({
            fileId,
            requestBody: { trashed: true },
            supportsAllDrives: false,
          });
          console.info("[DRIVE_SYNC] Moved duplicate Drive file to Trash", {
            accountName: item.account.name,
            duplicateDriveFileId: fileId,
            originalDriveFileId: existingDriveId,
            fileName: item.file.name,
            md5Checksum: md5,
          });
        } catch (err) {
          console.warn("[DRIVE_SYNC] Failed to trash duplicate Drive file", {
            accountName: item.account.name,
            duplicateDriveFileId: fileId,
            fileName: item.file.name,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        duplicatesTrashed++;
        continue;
      }
      if (!existingDriveId) {
        seenMd5ToDriveId.set(md5, fileId);
      }
    }

    uniqueItems.push(item);
  }

  await upsertSyncedFilesBatch(uniqueItems);
  return { upserted: uniqueItems.length, duplicatesTrashed };
}

async function crawlRootFoldersInitial(
  drive: drive_v3.Drive,
  account: DriveAccountConfig
): Promise<{
  foldersIndexed: number;
  filesIndexed: number;
  duplicatesTrashed: number;
}> {
  let foldersIndexed = 0;
  let filesIndexed = 0;
  let duplicatesTrashed = 0;
  const seenMd5ToDriveId = new Map<string, string>();

  for (const rootId of account.rootFolderIds) {
    const rootResp = await drive.files.get({
      fileId: rootId,
      fields: "id, name, trashed, mimeType",
      supportsAllDrives: false,
    });
    if (!rootResp.data.id || rootResp.data.trashed) continue;

    const rootName = rootResp.data.name || rootId;
    await upsertFolder({
      accountName: account.name,
      driveFolderId: rootId,
      name: rootName,
      parentDriveId: null,
      rootFolderId: rootId,
      folderPath: rootName,
    });
    foldersIndexed++;

    const queue: Array<{ folderId: string; path: string }> = [
      { folderId: rootId, path: rootName },
    ];
    const visited = new Set<string>();

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current.folderId)) continue;
      visited.add(current.folderId);

      let pageToken: string | undefined;
      do {
        const listResp = await drive.files.list({
          q: `'${current.folderId}' in parents and trashed = false`,
          pageSize: 100,
          pageToken,
          fields:
            "nextPageToken, files(id, name, mimeType, size, md5Checksum, parents, webViewLink, modifiedTime, trashed)",
          supportsAllDrives: false,
          includeItemsFromAllDrives: false,
        });

        const pageFiles: SyncedFileInput[] = [];
        for (const item of listResp.data.files || []) {
          if (!item.id || item.trashed) continue;
          if (item.mimeType === FOLDER_MIME) {
            const subPath = `${current.path} / ${item.name || item.id}`;
            await upsertFolder({
              accountName: account.name,
              driveFolderId: item.id,
              name: item.name || item.id,
              parentDriveId: current.folderId,
              rootFolderId: rootId,
              folderPath: subPath,
            });
            foldersIndexed++;
            queue.push({ folderId: item.id, path: subPath });
          } else {
            pageFiles.push({
              account,
              rootFolderId: rootId,
              parentDriveId: current.folderId,
              file: item,
            });
          }
        }
        const batchResult = await syncUniqueAndUpsertFiles(
          drive,
          pageFiles,
          seenMd5ToDriveId
        );
        filesIndexed += batchResult.upserted;
        duplicatesTrashed += batchResult.duplicatesTrashed;

        pageToken = listResp.data.nextPageToken || undefined;
      } while (pageToken);
    }
  }

  return { foldersIndexed, filesIndexed, duplicatesTrashed };
}

export interface AccountSyncSummary {
  accountName: string;
  mode: "initial_crawl" | "changes_list";
  changesProcessed: number;
  keptInRootFolders: number;
  ignoredOutsideRoots: number;
  removedOrTrashed: number;
  duplicatesTrashed: number;
  newStartPageToken: string;
}

/**
 * Independently syncs one configured Drive account.
 * - First run: fetches startPageToken, crawls configured rootFolderIds, stores token.
 * - Subsequent runs: calls drive.changes.list and keeps ONLY changes whose
 *   ancestors include one of account.rootFolderIds.
 */
export async function syncDriveAccount(
  account: DriveAccountConfig
): Promise<AccountSyncSummary> {
  const drive = getDriveClientForAccount(account);

  const stateRes = await query<{ start_page_token: string | null }>(
    `SELECT start_page_token FROM drive_sync_state WHERE account_name = $1`,
    [account.name]
  );

  let pageToken = stateRes.rows[0]?.start_page_token || null;

  try {
    if (!pageToken) {
      // Grab startPageToken BEFORE crawling so edits during initial crawl are captured next run
      const tokenResp = await drive.changes.getStartPageToken({
        supportsAllDrives: false,
      });
      const initialToken = tokenResp.data.startPageToken;
      if (!initialToken) {
        throw new Error(`Failed to obtain Drive startPageToken for ${account.name}`);
      }

      const crawl = await crawlRootFoldersInitial(drive, account);

      await query(
        `INSERT INTO drive_sync_state (account_name, start_page_token, last_synced_at, last_error, updated_at)
         VALUES ($1, $2, NOW(), NULL, NOW())
         ON CONFLICT (account_name) DO UPDATE
           SET start_page_token = EXCLUDED.start_page_token,
               last_synced_at = NOW(),
               last_error = NULL,
               updated_at = NOW()`,
        [account.name, initialToken]
      );

      return {
        accountName: account.name,
        mode: "initial_crawl",
        changesProcessed:
          crawl.foldersIndexed + crawl.filesIndexed + crawl.duplicatesTrashed,
        keptInRootFolders: crawl.foldersIndexed + crawl.filesIndexed,
        ignoredOutsideRoots: 0,
        removedOrTrashed: 0,
        duplicatesTrashed: crawl.duplicatesTrashed,
        newStartPageToken: initialToken,
      };
    }

    const folderCache = new Map<string, FolderMeta | null>();
    const seenMd5ToDriveId = new Map<string, string>();
    let nextPageToken: string | undefined = pageToken;
    let newStartPageToken = pageToken;
    let changesProcessed = 0;
    let keptInRootFolders = 0;
    let ignoredOutsideRoots = 0;
    let removedOrTrashed = 0;
    let duplicatesTrashed = 0;

    while (nextPageToken) {
      const resp: { data: drive_v3.Schema$ChangeList } =
        await drive.changes.list({
        pageToken: nextPageToken,
        spaces: "drive",
        includeItemsFromAllDrives: false,
        supportsAllDrives: false,
        includeRemoved: true,
        pageSize: 100,
        fields:
          "nextPageToken, newStartPageToken, changes(fileId, removed, file(id, name, mimeType, size, md5Checksum, parents, trashed, modifiedTime, webViewLink))",
      });

      const changes = resp.data.changes || [];
      for (const change of changes) {
        changesProcessed++;
        const fileId = change.fileId;
        if (!fileId) continue;

        if (change.removed || change.file?.trashed) {
          await query(
            `UPDATE resources
             SET is_deleted = TRUE,
                 deleted_at = COALESCE(deleted_at, NOW()),
                 updated_at = NOW()
             WHERE account_name = $1 AND drive_file_id = $2`,
            [account.name, fileId]
          );
          await query(
            `UPDATE drive_folders
             SET is_deleted = TRUE,
                 deleted_at = COALESCE(deleted_at, NOW()),
                 updated_at = NOW()
             WHERE account_name = $1 AND drive_folder_id = $2`,
            [account.name, fileId]
          );
          removedOrTrashed++;
          continue;
        }

        const file = change.file;
        if (!file) continue;

        const ancestor = await resolveRootAncestor(
          drive,
          account,
          fileId,
          file.parents || [],
          folderCache
        );

        if (!ancestor) {
          // Outside configured rootFolderIds: ignore, and mark deleted if it was moved out
          await query(
            `UPDATE resources
             SET is_deleted = TRUE,
                 deleted_at = COALESCE(deleted_at, NOW()),
                 updated_at = NOW()
             WHERE account_name = $1 AND drive_file_id = $2 AND is_deleted = FALSE`,
            [account.name, fileId]
          );
          await query(
            `UPDATE drive_folders
             SET is_deleted = TRUE,
                 deleted_at = COALESCE(deleted_at, NOW()),
                 updated_at = NOW()
             WHERE account_name = $1 AND drive_folder_id = $2 AND is_deleted = FALSE`,
            [account.name, fileId]
          );
          ignoredOutsideRoots++;
          continue;
        }

        keptInRootFolders++;
        const parentDriveId = file.parents?.[0] || ancestor.rootFolderId;

        if (file.mimeType === FOLDER_MIME) {
          const isRoot = account.rootFolderIds.includes(fileId);
          const folderPath = isRoot
            ? file.name || fileId
            : [...ancestor.pathSegments, file.name || fileId].join(" / ");
          await upsertFolder({
            accountName: account.name,
            driveFolderId: fileId,
            name: file.name || fileId,
            parentDriveId: isRoot ? null : parentDriveId,
            rootFolderId: ancestor.rootFolderId,
            folderPath,
          });
        } else {
          const res = await syncUniqueAndUpsertFiles(
            drive,
            [
              {
                account,
                rootFolderId: ancestor.rootFolderId,
                parentDriveId,
                file,
              },
            ],
            seenMd5ToDriveId
          );
          duplicatesTrashed += res.duplicatesTrashed;
        }
      }

      if (resp.data.newStartPageToken) {
        newStartPageToken = resp.data.newStartPageToken;
      }
      nextPageToken = resp.data.nextPageToken || undefined;
    }

    await query(
      `INSERT INTO drive_sync_state (account_name, start_page_token, last_synced_at, last_error, updated_at)
       VALUES ($1, $2, NOW(), NULL, NOW())
       ON CONFLICT (account_name) DO UPDATE
         SET start_page_token = EXCLUDED.start_page_token,
             last_synced_at = NOW(),
             last_error = NULL,
             updated_at = NOW()`,
      [account.name, newStartPageToken]
    );

    return {
      accountName: account.name,
      mode: "changes_list",
      changesProcessed,
      keptInRootFolders,
      ignoredOutsideRoots,
      removedOrTrashed,
      duplicatesTrashed,
      newStartPageToken,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await query(
      `INSERT INTO drive_sync_state (account_name, last_error, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (account_name) DO UPDATE
         SET last_error = EXCLUDED.last_error,
             updated_at = NOW()`,
      [account.name, errMsg]
    );
    throw err;
  }
}

export async function syncAllDriveAccounts(): Promise<AccountSyncSummary[]> {
  const { driveAccounts } = getEnv();
  const summaries: AccountSyncSummary[] = [];
  for (const account of driveAccounts) {
    const summary = await syncDriveAccount(account);
    summaries.push(summary);
  }
  return summaries;
}
