import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { requireAdminApiAccess } from "@/lib/workers/api-auth";
import { withSignedWorkerMedia } from "@/lib/workers/document-upload-server";
import { fetchWorkersWithRelations } from "@/lib/workers/queries";

export async function GET(request: Request) {
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;

  try {
    const supabase = createSupabaseServerClient();
    const { data, error } = await fetchWorkersWithRelations(supabase);
    if (error) {
      return NextResponse.json({ success: false, message: error }, { status: 500 });
    }
    const workers = await Promise.all(
      (data ?? []).map((worker) => withSignedWorkerMedia(supabase, worker)),
    );
    return NextResponse.json({ success: true, workers });
  } catch {
    return NextResponse.json(
      { success: false, message: "Internal Server Error" },
      { status: 500 },
    );
  }
}
