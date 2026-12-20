import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { query } from "@/lib/db";
import { getOpenRequestsCount, listNoteRequests } from "@/lib/requests";

export const dynamic = "force-dynamic";

const createRequestSchema = z.object({
  title: z.string().trim().min(1, "Topic / title is required").max(200),
  details: z.string().trim().max(1000).optional().default(""),
  targetFolderId: z.string().trim().max(200).nullable().optional(),
  targetFolderPath: z.string().trim().max(500).nullable().optional(),
});

export async function GET(request: NextRequest) {
  const auth = await requireRole("viewer");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const rawStatus = new URL(request.url).searchParams.get("status");
  const statusFilter =
    rawStatus === "open" || rawStatus === "fulfilled" ? rawStatus : undefined;

  const data = await listNoteRequests(statusFilter);
  return NextResponse.json(data);
}

export async function POST(request: NextRequest) {
  const auth = await requireRole("contributor");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }
  const user = auth.user;

  const body = await request.json().catch(() => null);
  const parsed = createRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid request input" },
      { status: 400 }
    );
  }

  const { title, details, targetFolderId, targetFolderPath } = parsed.data;

  const inserted = await query<{
    id: string;
    target_folder_id: string | null;
    target_folder_path: string | null;
    title: string;
    details: string;
    status: "open" | "fulfilled";
    created_at: string;
  }>(
    `INSERT INTO note_requests (
       requester_user_id, target_folder_id, target_folder_path, title, details
     ) VALUES ($1, $2, $3, $4, $5)
     RETURNING id, target_folder_id, target_folder_path, title, details, status, created_at`,
    [
      user.id,
      targetFolderId || null,
      targetFolderPath || null,
      title,
      details,
    ]
  );

  const openCount = await getOpenRequestsCount();
  const row = inserted.rows[0];

  return NextResponse.json(
    {
      request: {
        ...row,
        requester_email: user.email,
        fulfilled_resource_id: null,
        fulfilled_at: null,
        fulfiller_email: null,
        fulfilled_title: null,
        fulfilled_file_name: null,
        fulfilled_folder_path: null,
        fulfilled_size_bytes: null,
      },
      openCount,
    },
    { status: 201 }
  );
}
