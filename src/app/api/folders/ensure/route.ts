import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, roleGuardErrorResponse } from "@/lib/rbac";
import { ensureNestedFolders } from "@/lib/drive";

const ensureSchema = z.object({
  accountName: z.string().trim().min(1, "Drive account is required"),
  destinationFolderId: z.string().trim().min(1, "Destination folder is required"),
  relativePaths: z.array(z.string()).max(500),
});

export async function POST(request: NextRequest) {
  const auth = await requireRole("contributor");
  if (!auth.ok) {
    return roleGuardErrorResponse(auth);
  }

  const body = await request.json().catch(() => null);
  const parsed = ensureSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid folder paths payload" },
      { status: 400 }
    );
  }

  try {
    const result = await ensureNestedFolders(parsed.data);
    return NextResponse.json(result);
  } catch (err) {
    console.error("[ENSURE FOLDERS ERROR]", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to prepare destination subfolders",
      },
      { status: 500 }
    );
  }
}
