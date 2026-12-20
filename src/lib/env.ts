import { z } from "zod";

/**
 * Extracts a Google Drive folder ID from either a raw folder ID or a full
 * Google Drive folder URL (e.g. https://drive.google.com/drive/folders/1AbC...?usp=sharing).
 */
export function extractDriveFolderId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  if (trimmed.includes("://") || trimmed.includes("drive.google.com")) {
    try {
      const normalizedUrl = trimmed.startsWith("http")
        ? trimmed
        : `https://${trimmed}`;
      const url = new URL(normalizedUrl);

      const folderMatch = url.pathname.match(/\/folders\/([a-zA-Z0-9_-]+)/);
      if (folderMatch?.[1]) {
        return folderMatch[1];
      }

      const idParam = url.searchParams.get("id")?.trim();
      if (idParam) {
        return idParam;
      }
    } catch {
      // Fall through to regex fallback
    }
  }

  const regexFallback = trimmed.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (regexFallback?.[1]) {
    return regexFallback[1];
  }

  return trimmed.replace(/[/?#].*$/, "");
}

const driveAccountSchema = z.object({
  name: z.string().min(1, "Drive account name is required"),
  refreshToken: z.string().min(1, "Drive refreshToken is required"),
  rootFolderIds: z
    .array(z.string().min(1))
    .min(1, "At least one rootFolderId is required per Drive account"),
});

export type DriveAccountConfig = z.infer<typeof driveAccountSchema>;

export function parseRootFolderList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => extractDriveFolderId(item))
    .filter(Boolean);
}

function parseDriveAccounts(raw: string | undefined): DriveAccountConfig[] {
  if (raw && raw.trim() !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(
        `Invalid DRIVE_ACCOUNTS JSON: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    return z
      .array(driveAccountSchema)
      .parse(parsed)
      .map((acc) => ({
        ...acc,
        rootFolderIds: acc.rootFolderIds
          .map((id) => extractDriveFolderId(id))
          .filter(Boolean),
      }))
      .filter((acc) => acc.rootFolderIds.length > 0);
  }

  // Fallback for single-account deployments using standalone Drive env vars
  const singleRefreshToken = process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim();
  const rootIds = parseRootFolderList(
    process.env.GOOGLE_DRIVE_FOLDER_URL ||
      process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID
  );

  if (singleRefreshToken && rootIds.length > 0) {
    return [
      {
        name: process.env.GOOGLE_DRIVE_ACCOUNT_NAME?.trim() || "Main Archive",
        refreshToken: singleRefreshToken,
        rootFolderIds: rootIds,
      },
    ];
  }

  return [];
}

function parseEmailList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

function parseAllowedEmailDomains(): {
  allowedEmailDomains: string[];
  allowAnyEmailDomain: boolean;
} {
  // Prefer ALLOWED_EMAIL_DOMAINS; fall back to legacy COLLEGE_EMAIL_DOMAIN if set
  const hasExplicit = process.env.ALLOWED_EMAIL_DOMAINS !== undefined;
  const raw = hasExplicit
    ? process.env.ALLOWED_EMAIL_DOMAINS || ""
    : process.env.COLLEGE_EMAIL_DOMAIN || "";

  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === "*") {
    return { allowedEmailDomains: [], allowAnyEmailDomain: true };
  }

  const domains = trimmed
    .split(",")
    .map((d) => d.trim().replace(/^@+/, "").toLowerCase())
    .filter(Boolean);

  if (domains.length === 0 || domains.includes("*")) {
    return { allowedEmailDomains: [], allowAnyEmailDomain: true };
  }

  return { allowedEmailDomains: domains, allowAnyEmailDomain: false };
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function nonNegativeInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

export function getEnv() {
  const { allowedEmailDomains, allowAnyEmailDomain } =
    parseAllowedEmailDomains();

  const rateLimitRaw = process.env.RATE_LIMIT_ENABLED?.trim().toLowerCase();
  const rateLimitEnabled =
    rateLimitRaw !== "false" && rateLimitRaw !== "0" && rateLimitRaw !== "off";

  return {
    appName: process.env.NEXT_PUBLIC_APP_NAME?.trim() || "Campus Resource Hub",
    instituteName:
      process.env.NEXT_PUBLIC_INSTITUTE_NAME?.trim() || "Your Institute",
    appUrl: (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(
      /\/+$/,
      ""
    ),
    databaseUrl: process.env.DATABASE_URL || "",
    sessionSecret: process.env.SESSION_SECRET || "",
    syncApiSecret: process.env.SYNC_API_SECRET || "",
    googleClientId: process.env.GOOGLE_CLIENT_ID || "",
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
    allowedEmailDomains,
    allowAnyEmailDomain,
    collegeEmailDomain: allowedEmailDomains[0] || "",
    extraAllowedEmails: parseEmailList(process.env.EXTRA_ALLOWED_EMAILS),
    adminEmails: parseEmailList(process.env.ADMIN_EMAILS),
    driveAccounts: parseDriveAccounts(process.env.DRIVE_ACCOUNTS),
    maxUploadSizeMb: positiveInt(process.env.MAX_UPLOAD_SIZE_MB, 25),
    rateLimitEnabled,
    autoSyncIntervalMinutes: nonNegativeInt(
      process.env.AUTO_SYNC_INTERVAL_MINUTES,
      0
    ),
    clamavHost: process.env.CLAMAV_HOST?.trim() || "",
    clamavPort: positiveInt(process.env.CLAMAV_PORT, 3310),
    sofficePath: process.env.SOFFICE_PATH?.trim() || "",
    geminiApiKey: process.env.GEMINI_API_KEY || "",
    geminiEmbeddingModel:
      process.env.GEMINI_EMBEDDING_MODEL?.trim() || "gemini-embedding-2",
    embeddingDimensions: positiveInt(process.env.EMBEDDING_DIMENSIONS, 768),
    maxExtractedChars: positiveInt(process.env.MAX_EXTRACTED_CHARS, 25000),
    maxChunksPerFile: positiveInt(process.env.MAX_CHUNKS_PER_FILE, 12),
    chunkSizeChars: positiveInt(process.env.CHUNK_SIZE_CHARS, 2200),
  };
}
