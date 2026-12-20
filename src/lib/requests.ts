import { query } from "./db";

export interface NoteRequestDTO {
  id: string;
  target_folder_id: string | null;
  target_folder_path: string | null;
  title: string;
  details: string;
  status: "open" | "fulfilled";
  created_at: string;
  requester_email: string;
  fulfilled_resource_id: string | null;
  fulfilled_at: string | null;
  fulfiller_email: string | null;
  fulfilled_title: string | null;
  fulfilled_file_name: string | null;
  fulfilled_folder_path: string | null;
  fulfilled_size_bytes: number | null;
}

export async function getOpenRequestsCount(): Promise<number> {
  const res = await query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt FROM note_requests WHERE status = 'open'`
  );
  return res.rows[0]?.cnt ?? 0;
}

export async function listNoteRequests(statusFilter?: "open" | "fulfilled") {
  const res = await query<NoteRequestDTO>(
    `SELECT
       nr.id,
       nr.target_folder_id,
       nr.target_folder_path,
       nr.title,
       nr.details,
       nr.status,
       nr.created_at,
       req_u.email AS requester_email,
       nr.fulfilled_resource_id,
       nr.fulfilled_at,
       ful_u.email AS fulfiller_email,
       r.title AS fulfilled_title,
       r.file_name AS fulfilled_file_name,
       df.folder_path AS fulfilled_folder_path,
       r.size_bytes AS fulfilled_size_bytes
     FROM note_requests nr
     JOIN users req_u ON req_u.id = nr.requester_user_id
     LEFT JOIN users ful_u ON ful_u.id = nr.fulfilled_by_user_id
     LEFT JOIN resources r
       ON r.id = nr.fulfilled_resource_id AND r.is_deleted = FALSE
     LEFT JOIN drive_folders df
       ON df.account_name = r.account_name AND df.drive_folder_id = r.parent_drive_id
     WHERE ($1::text IS NULL OR nr.status = $1)
     ORDER BY
       CASE WHEN nr.status = 'open' THEN 0 ELSE 1 END ASC,
       nr.created_at DESC
     LIMIT 200`,
    [statusFilter || null]
  );

  const openCount = await getOpenRequestsCount();
  return { requests: res.rows, openCount };
}
