import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  EXAM_TYPES,
  inferResourceMetadata,
  RESOURCE_TYPES,
  type ExamType,
  type ResourceType,
} from "@/lib/auto-tagger";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { enforceRateLimit } from "@/lib/rate-limit";
import { query } from "@/lib/db";
import {
  DriveStorageFullError,
  findDriveAccount,
  uploadFileToDrive,
} from "@/lib/drive";
import { FileValidationError, validateUploadFile } from "@/lib/validation";

export async function POST(request: NextRequest) {
  const auth = await requireRole("contributor");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }
  const user = auth.user;

  const rateLimited = enforceRateLimit(request, "upload", user.id);
  if (rateLimited) {
    return rateLimited;
  }

  const totalStart = performance.now();

  try {
    const formData = await request.formData();
    const accountName = String(formData.get("accountName") || "").trim();
    const folderId = String(formData.get("folderId") || "").trim();
    const customTitle = String(formData.get("title") || "").trim();
    const requestId = String(formData.get("requestId") || "").trim();
    const rawSubjectCode = String(formData.get("subjectCode") || "").trim();
    const rawSemester = String(formData.get("semester") || "").trim();
    const rawResourceType = String(formData.get("resourceType") || "").trim();
    const rawExamType = String(formData.get("examType") || "").trim();
    const rawAcademicYear = String(formData.get("academicYear") || "").trim();
    const rawTags = String(formData.get("tags") || "").trim();
    const file = formData.get("file");

    if (!accountName || !folderId) {
      return NextResponse.json(
        { error: "Please select both a Drive account and a destination folder." },
        { status: 400 }
      );
    }

    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Please attach a file to upload." },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const { safeFileName, validatedMimeType } = validateUploadFile({
      fileName: file.name,
      mimeType: file.type,
      buffer,
    });

    // Step 1: Compute MD5 hash & check Supabase for duplicates (alongside cached folder lookup)
    const md5Start = performance.now();
    const md5Checksum = crypto.createHash("md5").update(buffer).digest("hex");
    const account = findDriveAccount(accountName);

    const [dupRes, folderRes] = await Promise.all([
      query<{
        id: string;
        title: string;
        file_name: string;
        folder_path: string | null;
      }>(
        `SELECT r.id, r.title, r.file_name, df.folder_path
         FROM resources r
         LEFT JOIN drive_folders df
           ON df.account_name = r.account_name AND df.drive_folder_id = r.parent_drive_id
         WHERE r.md5_checksum = $1 AND r.is_deleted = FALSE
         LIMIT 1`,
        [md5Checksum]
      ),
      query<{ root_folder_id: string; folder_path: string }>(
        `SELECT root_folder_id, folder_path
         FROM drive_folders
         WHERE account_name = $1 AND drive_folder_id = $2 AND is_deleted = FALSE
         LIMIT 1`,
        [accountName, folderId]
      ),
    ]);
    const md5CheckMs = Math.round(performance.now() - md5Start);

    if (dupRes.rows.length > 0) {
      const existing = dupRes.rows[0];
      const location = existing.folder_path
        ? `${existing.folder_path} / ${existing.file_name}`
        : existing.file_name;

      console.log("[UPLOAD TIMING] Duplicate blocked", {
        fileName: safeFileName,
        sizeBytes: buffer.byteLength,
        md5Check: `${md5CheckMs}ms`,
      });

      return NextResponse.json(
        {
          error: `This exact file is already uploaded at: ${location}`,
          duplicate: {
            id: existing.id,
            title: existing.title,
            fileName: existing.file_name,
            folderPath: existing.folder_path,
            viewUrl: `/api/resources/${existing.id}/download?inline=1`,
            downloadUrl: `/api/resources/${existing.id}/download`,
          },
        },
        { status: 409 }
      );
    }

    const isConfiguredRoot = account.rootFolderIds.includes(folderId);
    const folderRow = folderRes.rows[0];
    if (!isConfiguredRoot && !folderRow) {
      return NextResponse.json(
        { error: "Selected destination folder is invalid or unavailable." },
        { status: 400 }
      );
    }

    const rootFolderId = folderRow?.root_folder_id || folderId;
    const folderPath = folderRow?.folder_path || null;

    // Step 2: Upload raw unmodified bytes directly to Drive with minimal response fields
    const driveStart = performance.now();
    const uploaded = await uploadFileToDrive({
      accountName,
      folderId,
      rootFolderId,
      fileName: safeFileName,
      mimeType: validatedMimeType,
      buffer,
    });
    const driveUploadMs = Math.round(performance.now() - driveStart);

    // Step 3: Insert metadata row into Supabase (no heavy PDF parsing or Gemini embeddings here)
    const dbStart = performance.now();
    const title = customTitle || safeFileName.replace(/\.[^/.]+$/, "");
    const storedMd5 = uploaded.md5Checksum || md5Checksum;

    const inferred = inferResourceMetadata({
      folderPath,
      fileName: uploaded.fileName,
      title,
    });

    const subjectCode = rawSubjectCode
      ? rawSubjectCode.toUpperCase().slice(0, 32)
      : inferred.subjectCode;
    const semester = rawSemester ? rawSemester.slice(0, 32) : inferred.semester;
    const resourceType: ResourceType = (
      RESOURCE_TYPES as readonly string[]
    ).includes(rawResourceType)
      ? (rawResourceType as ResourceType)
      : inferred.resourceType;
    const examType: ExamType = (EXAM_TYPES as readonly string[]).includes(
      rawExamType
    )
      ? (rawExamType as ExamType)
      : inferred.examType;
    const academicYear = rawAcademicYear
      ? rawAcademicYear.slice(0, 32)
      : inferred.academicYear;

    let extraTags: string[] = [];
    if (rawTags) {
      if (rawTags.startsWith("[")) {
        try {
          const parsedTags = JSON.parse(rawTags);
          if (Array.isArray(parsedTags)) {
            extraTags = parsedTags.map((t) => String(t).trim().toLowerCase());
          }
        } catch {
          extraTags = [];
        }
      } else {
        extraTags = rawTags
          .split(",")
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean);
      }
    }

    const finalTags = Array.from(
      new Set([
        ...extraTags,
        ...inferred.tags,
        ...(subjectCode ? [subjectCode.toLowerCase()] : []),
        ...(semester ? [semester.toLowerCase()] : []),
        ...(resourceType !== "other" ? [resourceType] : []),
        ...(examType ? [examType] : []),
        ...(academicYear ? [academicYear] : []),
      ])
    )
      .filter((t) => t.length > 0 && t.length <= 40)
      .slice(0, 15);

    const insertRes = await query<{ id: string; created_at: string }>(
      `INSERT INTO resources (
         account_name, drive_file_id, root_folder_id, parent_drive_id,
         title, file_name, mime_type, size_bytes, md5_checksum,
         subject_code, semester, resource_type, exam_type, academic_year, tags,
         uploaded_by_user_id, extracted_text, is_deleted,
         drive_modified_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, '', FALSE, $17, NOW())
       ON CONFLICT (account_name, drive_file_id) DO UPDATE
         SET title = EXCLUDED.title,
             md5_checksum = COALESCE(EXCLUDED.md5_checksum, resources.md5_checksum),
             subject_code = COALESCE(EXCLUDED.subject_code, resources.subject_code),
             semester = COALESCE(EXCLUDED.semester, resources.semester),
             resource_type = EXCLUDED.resource_type,
             exam_type = COALESCE(EXCLUDED.exam_type, resources.exam_type),
             academic_year = COALESCE(EXCLUDED.academic_year, resources.academic_year),
             tags = EXCLUDED.tags,
             is_deleted = FALSE,
             deleted_at = NULL,
             deleted_by_user_id = NULL,
             drive_modified_at = EXCLUDED.drive_modified_at,
             updated_at = NOW()
       RETURNING id, created_at`,
      [
        uploaded.accountName,
        uploaded.driveFileId,
        uploaded.rootFolderId,
        folderId,
        title,
        uploaded.fileName,
        uploaded.mimeType,
        uploaded.sizeBytes,
        storedMd5,
        subjectCode,
        semester,
        resourceType,
        examType,
        academicYear,
        finalTags,
        user.id,
        uploaded.modifiedTime,
      ]
    );

    const resourceId = insertRes.rows[0].id;
    let fulfilledRequestId: string | null = null;

    if (requestId) {
      const fulfillRes = await query<{ id: string }>(
        `UPDATE note_requests
         SET status = 'fulfilled',
             fulfilled_resource_id = $2,
             fulfilled_by_user_id = $3,
             fulfilled_at = NOW(),
             updated_at = NOW()
         WHERE id = $1::uuid AND status = 'open'
         RETURNING id`,
        [requestId, resourceId, user.id]
      );
      fulfilledRequestId = fulfillRes.rows[0]?.id || null;
    }
    const dbInsertMs = Math.round(performance.now() - dbStart);
    const totalMs = Math.round(performance.now() - totalStart);

    console.log("[UPLOAD TIMING]", {
      fileName: uploaded.fileName,
      sizeBytes: uploaded.sizeBytes,
      md5Check: `${md5CheckMs}ms`,
      driveUpload: `${driveUploadMs}ms`,
      dbInsert: `${dbInsertMs}ms`,
      total: `${totalMs}ms`,
    });

    const createdResource = {
      id: resourceId,
      account_name: uploaded.accountName,
      drive_file_id: uploaded.driveFileId,
      root_folder_id: uploaded.rootFolderId,
      parent_drive_id: folderId,
      title,
      file_name: uploaded.fileName,
      mime_type: uploaded.mimeType,
      size_bytes: uploaded.sizeBytes,
      web_view_link: null,
      drive_modified_at: uploaded.modifiedTime,
      created_at: insertRes.rows[0].created_at,
      folder_path: folderPath,
      uploaded_by_email: user.email,
      subject_code: subjectCode,
      semester,
      resource_type: resourceType,
      exam_type: examType,
      academic_year: academicYear,
      tags: finalTags,
      download_count: 0,
      vote_score: 0,
      user_vote: 0,
      comment_count: 0,
    };

    return NextResponse.json(
      {
        id: resourceId,
        accountName: uploaded.accountName,
        folderId,
        title,
        fileName: uploaded.fileName,
        sizeBytes: uploaded.sizeBytes,
        fulfilledRequestId,
        resource: createdResource,
      },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof FileValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof DriveStorageFullError) {
      return NextResponse.json(
        { error: "Uploads are temporarily unavailable" },
        { status: 503 }
      );
    }
    console.error("[UPLOAD ERROR]", err);
    return NextResponse.json(
      { error: "Failed to upload resource. Please try again." },
      { status: 500 }
    );
  }
}
