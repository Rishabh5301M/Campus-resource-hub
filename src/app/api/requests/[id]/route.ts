import { NextRequest, NextResponse } from "next/server";
import { requireAdminUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { getOpenRequestsCount } from "@/lib/requests";

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdminUser();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  const deleted = await query<{ id: string }>(
    `DELETE FROM note_requests WHERE id = $1 RETURNING id`,
    [id]
  );

  if (deleted.rows.length === 0) {
    return NextResponse.json({ error: "Request not found" }, { status: 404 });
  }

  const openCount = await getOpenRequestsCount();
  return NextResponse.json({ ok: true, id, openCount });
}
