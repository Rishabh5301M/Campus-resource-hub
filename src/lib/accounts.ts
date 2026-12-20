import { getEnv } from "./env";
import { query } from "./db";

export interface DriveFolderDTO {
  id: string;
  name: string;
  parentId: string | null;
  rootFolderId: string;
  path: string;
}

export interface DriveAccountSectionDTO {
  name: string;
  rootFolderIds: string[];
  lastSyncedAt: string | null;
  lastError: string | null;
  folders: DriveFolderDTO[];
}

export async function getDriveAccountsOverview(): Promise<{
  maxUploadSizeMb: number;
  accounts: DriveAccountSectionDTO[];
}> {
  const { driveAccounts, maxUploadSizeMb } = getEnv();

  const [foldersRes, syncRes] = await Promise.all([
    query<{
      account_name: string;
      drive_folder_id: string;
      name: string;
      parent_drive_id: string | null;
      root_folder_id: string;
      folder_path: string;
    }>(
      `SELECT account_name, drive_folder_id, name, parent_drive_id, root_folder_id, folder_path
       FROM drive_folders
       WHERE is_deleted = FALSE
       ORDER BY account_name ASC, folder_path ASC`
    ),
    query<{
      account_name: string;
      last_synced_at: string | null;
      last_error: string | null;
    }>(`SELECT account_name, last_synced_at, last_error FROM drive_sync_state`),
  ]);

  const syncByAccount = new Map(
    syncRes.rows.map((row) => [row.account_name, row])
  );

  // Never expose refreshToken to the client
  const sections: DriveAccountSectionDTO[] = driveAccounts.map((acc) => {
    const folders: DriveFolderDTO[] = foldersRes.rows
      .filter((f) => f.account_name === acc.name)
      .map((f) => ({
        id: f.drive_folder_id,
        name: f.name,
        parentId: f.parent_drive_id,
        rootFolderId: f.root_folder_id,
        path: f.folder_path || f.name,
      }));

    // Ensure configured rootFolderIds always appear even before first sync
    for (const rootId of acc.rootFolderIds) {
      if (!folders.some((f) => f.id === rootId)) {
        folders.unshift({
          id: rootId,
          name: `Root Folder (${rootId.slice(0, 8)}...)`,
          parentId: null,
          rootFolderId: rootId,
          path: `Root Folder (${rootId.slice(0, 8)}...)`,
        });
      }
    }

    const sync = syncByAccount.get(acc.name);
    return {
      name: acc.name,
      rootFolderIds: acc.rootFolderIds,
      lastSyncedAt: sync?.last_synced_at || null,
      lastError: sync?.last_error || null,
      folders,
    };
  });

  // Fallback: if drive_folders contains synced rows whose account_name isn't in
  // DRIVE_ACCOUNTS (e.g. account renamed in env), still surface them cleanly.
  const configuredNames = new Set(driveAccounts.map((a) => a.name));
  const extraAccountNames = Array.from(
    new Set(
      foldersRes.rows
        .map((f) => f.account_name)
        .filter((name) => !configuredNames.has(name))
    )
  );

  for (const extraName of extraAccountNames) {
    const folders: DriveFolderDTO[] = foldersRes.rows
      .filter((f) => f.account_name === extraName)
      .map((f) => ({
        id: f.drive_folder_id,
        name: f.name,
        parentId: f.parent_drive_id,
        rootFolderId: f.root_folder_id,
        path: f.folder_path || f.name,
      }));
    const rootFolderIds = Array.from(
      new Set(folders.map((f) => f.rootFolderId).filter(Boolean))
    );
    const sync = syncByAccount.get(extraName);
    sections.push({
      name: extraName,
      rootFolderIds,
      lastSyncedAt: sync?.last_synced_at || null,
      lastError: sync?.last_error || null,
      folders,
    });
  }

  return {
    maxUploadSizeMb,
    accounts: sections,
  };
}
