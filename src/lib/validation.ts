import path from "node:path";
import { getEnv } from "./env";

export interface AllowedFileRule {
  mimeTypes: string[];
  magicCheck: (buf: Buffer) => boolean;
}

const isPdfMagic = (buf: Buffer) =>
  buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-";

const isPngMagic = (buf: Buffer) =>
  buf.length >= 8 &&
  buf[0] === 0x89 &&
  buf[1] === 0x50 &&
  buf[2] === 0x4e &&
  buf[3] === 0x47 &&
  buf[4] === 0x0d &&
  buf[5] === 0x0a &&
  buf[6] === 0x1a &&
  buf[7] === 0x0a;

const isJpegMagic = (buf: Buffer) =>
  buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;

const isWebpMagic = (buf: Buffer) =>
  buf.length >= 12 &&
  buf.subarray(0, 4).toString("ascii") === "RIFF" &&
  buf.subarray(8, 12).toString("ascii") === "WEBP";

const isZipMagic = (buf: Buffer) =>
  buf.length >= 4 &&
  buf[0] === 0x50 &&
  buf[1] === 0x4b &&
  (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07) &&
  (buf[3] === 0x04 || buf[3] === 0x06 || buf[3] === 0x08);

const isLikelyPlainText = (buf: Buffer) => {
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  for (let i = 0; i < sample.length; i++) {
    // Disallow NUL bytes in plain text files
    if (sample[i] === 0x00) return false;
  }
  return true;
};

export const ALLOWED_FILE_RULES: Record<string, AllowedFileRule> = {
  ".pdf": {
    mimeTypes: ["application/pdf"],
    magicCheck: isPdfMagic,
  },
  ".png": {
    mimeTypes: ["image/png"],
    magicCheck: isPngMagic,
  },
  ".jpg": {
    mimeTypes: ["image/jpeg"],
    magicCheck: isJpegMagic,
  },
  ".jpeg": {
    mimeTypes: ["image/jpeg"],
    magicCheck: isJpegMagic,
  },
  ".webp": {
    mimeTypes: ["image/webp"],
    magicCheck: isWebpMagic,
  },
  ".txt": {
    mimeTypes: ["text/plain"],
    magicCheck: isLikelyPlainText,
  },
  ".md": {
    mimeTypes: ["text/markdown", "text/plain"],
    magicCheck: isLikelyPlainText,
  },
  ".csv": {
    mimeTypes: ["text/csv", "application/csv", "text/plain"],
    magicCheck: isLikelyPlainText,
  },
  ".docx": {
    mimeTypes: [
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
    magicCheck: isZipMagic,
  },
  ".pptx": {
    mimeTypes: [
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ],
    magicCheck: isZipMagic,
  },
  ".xlsx": {
    mimeTypes: [
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ],
    magicCheck: isZipMagic,
  },
  ".zip": {
    mimeTypes: ["application/zip", "application/x-zip-compressed"],
    magicCheck: isZipMagic,
  },
};

export const ALLOWED_EXTENSIONS_LABEL = Object.keys(ALLOWED_FILE_RULES).join(", ");

export function sanitizeFileName(rawName: string): string {
  const base = path.basename(rawName).replace(/[^\w.\-() ]+/g, "_").trim();
  return base || "resource";
}

export class FileValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileValidationError";
  }
}

/**
 * Validates upload size (MAX_UPLOAD_SIZE_MB, default 25 MB), file extension,
 * declared MIME type, and actual binary magic bytes.
 * Does NOT compress or convert files.
 */
export function validateUploadFile(params: {
  fileName: string;
  mimeType: string;
  buffer: Buffer;
}): { safeFileName: string; extension: string; validatedMimeType: string } {
  const { maxUploadSizeMb } = getEnv();
  const maxBytes = maxUploadSizeMb * 1024 * 1024;

  if (!params.buffer || params.buffer.byteLength === 0) {
    throw new FileValidationError("Uploaded file is empty.");
  }

  if (params.buffer.byteLength > maxBytes) {
    throw new FileValidationError(
      `File exceeds the maximum allowed size of ${maxUploadSizeMb} MB.`
    );
  }

  const safeFileName = sanitizeFileName(params.fileName);
  const ext = path.extname(safeFileName).toLowerCase();
  const rule = ALLOWED_FILE_RULES[ext];

  if (!rule) {
    throw new FileValidationError(
      `Unsupported file type "${ext || "unknown"}". Allowed types: ${ALLOWED_EXTENSIONS_LABEL}`
    );
  }

  const normalizedMime = params.mimeType.split(";")[0].trim().toLowerCase();
  if (!rule.mimeTypes.includes(normalizedMime)) {
    throw new FileValidationError(
      `MIME type "${normalizedMime || "unknown"}" does not match extension "${ext}".`
    );
  }

  if (!rule.magicCheck(params.buffer)) {
    throw new FileValidationError(
      `File contents do not match the declared ${ext} file format.`
    );
  }

  return {
    safeFileName,
    extension: ext,
    validatedMimeType: normalizedMime,
  };
}
