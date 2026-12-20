import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { query } from "@/lib/db";
import { simHashHammingDistance } from "@/lib/simhash";

const checkSchema = z.object({
  md5Checksum: z.string().trim().max(64).optional(),
  fileName: z.string().trim().max(260).optional().default(""),
  title: z.string().trim().max(260).optional().default(""),
  contentSimhash: z.string().trim().max(32).optional(),
});

export async function POST(request: NextRequest) {
  const auth = await requireRole("contributor");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const body = await request.json().catch(() => null);
  const parsed = checkSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid duplicate check input" },
      { status: 400 }
    );
  }

  const { md5Checksum, fileName, title, contentSimhash } = parsed.data;
  const cleanTitle = title || fileName.replace(/\.[^/.]+$/, "");

  // 1. Exact MD5 duplicate check (authoritative blocking condition)
  let exactDuplicate: {
    id: string;
    title: string;
    fileName: string;
    folderPath: string | null;
    viewUrl: string;
    downloadUrl: string;
  } | null = null;

  if (md5Checksum) {
    const md5Res = await query<{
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
    );
    if (md5Res.rows.length > 0) {
      const row = md5Res.rows[0];
      exactDuplicate = {
        id: row.id,
        title: row.title,
        fileName: row.file_name,
        folderPath: row.folder_path,
        viewUrl: `/api/resources/${row.id}/download?inline=1`,
        downloadUrl: `/api/resources/${row.id}/download`,
      };
    }
  }

  // 2. Non-blocking pg_trgm title/filename similarity > 0.65
  const nearById = new Map<
    string,
    {
      id: string;
      title: string;
      fileName: string;
      folderPath: string | null;
      similarityScore: number;
      reason: "trigram" | "simhash";
      viewUrl: string;
    }
  >();

  if (cleanTitle || fileName) {
    const trgmRes = await query<{
      id: string;
      title: string;
      file_name: string;
      folder_path: string | null;
      sim_score: number;
    }>(
      `SELECT
         r.id,
         r.title,
         r.file_name,
         df.folder_path,
         GREATEST(
           CASE WHEN $1 <> '' THEN similarity(r.title, $1) ELSE 0 END,
           CASE WHEN $2 <> '' THEN similarity(r.file_name, $2) ELSE 0 END
         )::float AS sim_score
       FROM resources r
       LEFT JOIN drive_folders df
         ON df.account_name = r.account_name AND df.drive_folder_id = r.parent_drive_id
       WHERE r.is_deleted = FALSE
         AND (
           ($1 <> '' AND similarity(r.title, $1) > 0.65)
           OR ($2 <> '' AND similarity(r.file_name, $2) > 0.65)
         )
       ORDER BY sim_score DESC
       LIMIT 3`,
      [cleanTitle, fileName]
    );

    for (const row of trgmRes.rows) {
      if (exactDuplicate && row.id === exactDuplicate.id) continue;
      nearById.set(row.id, {
        id: row.id,
        title: row.title,
        fileName: row.file_name,
        folderPath: row.folder_path,
        similarityScore: Number(row.sim_score.toFixed(2)),
        reason: "trigram",
        viewUrl: `/api/resources/${row.id}/download?inline=1`,
      });
    }
  }

  // 3. Optional 64-bit content_simhash near-duplicate detection (Hamming distance <= 6)
  if (contentSimhash && /^[0-9a-f]{16}$/i.test(contentSimhash)) {
    const simRows = await query<{
      id: string;
      title: string;
      file_name: string;
      folder_path: string | null;
      content_simhash: string;
    }>(
      `SELECT r.id, r.title, r.file_name, df.folder_path, r.content_simhash
       FROM resources r
       LEFT JOIN drive_folders df
         ON df.account_name = r.account_name AND df.drive_folder_id = r.parent_drive_id
       WHERE r.is_deleted = FALSE AND r.content_simhash IS NOT NULL
       LIMIT 2000`
    );

    for (const row of simRows.rows) {
      if (exactDuplicate && row.id === exactDuplicate.id) continue;
      const dist = simHashHammingDistance(contentSimhash, row.content_simhash);
      if (dist <= 6 && !nearById.has(row.id)) {
        nearById.set(row.id, {
          id: row.id,
          title: row.title,
          fileName: row.file_name,
          folderPath: row.folder_path,
          similarityScore: Number(((64 - dist) / 64).toFixed(2)),
          reason: "simhash",
          viewUrl: `/api/resources/${row.id}/download?inline=1`,
        });
      }
    }
  }

  return NextResponse.json({
    exactDuplicate,
    nearDuplicates: Array.from(nearById.values()),
  });
}
