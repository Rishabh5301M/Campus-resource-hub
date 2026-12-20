import { Readable } from "node:stream";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { downloadDriveFileStream } from "@/lib/drive";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const res = await query<{
    account_name: string;
    drive_file_id: string;
    file_name: string;
    mime_type: string;
  }>(
    `SELECT account_name, drive_file_id, file_name, mime_type
     FROM resources
     WHERE id = $1 AND is_deleted = FALSE
     LIMIT 1`,
    [id]
  );

  if (res.rows.length === 0) {
    return NextResponse.json({ error: "Resource not found" }, { status: 404 });
  }

  const resource = res.rows[0];
  const inline = new URL(request.url).searchParams.get("inline") === "1";

  try {
    const nodeStream = await downloadDriveFileStream({
      accountName: resource.account_name,
      driveFileId: resource.drive_file_id,
    });

    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
    const disposition = inline ? "inline" : "attachment";

    return new NextResponse(webStream, {
      status: 200,
      headers: {
        "Content-Type": resource.mime_type || "application/octet-stream",
        "Content-Disposition": `${disposition}; filename="${encodeURIComponent(resource.file_name)}"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    console.error("[DOWNLOAD PROXY ERROR]", { resourceId: id, err });
    return NextResponse.json(
      { error: "Unable to stream file from Drive" },
      { status: 502 }
    );
  }
}
