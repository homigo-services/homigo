import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { requireAdminApiAccess } from "@/lib/workers/api-auth";
import { fetchServiceCatalog } from "@/lib/workers/service-resolver";

export async function GET(request: Request) {
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;

  try {
    const supabase = createSupabaseServerClient();
    const { data, error } = await fetchServiceCatalog(supabase);
    if (error) {
      return NextResponse.json({ success: false, message: error }, { status: 500 });
    }
    return NextResponse.json({ success: true, services: data });
  } catch {
    return NextResponse.json(
      { success: false, message: "Internal Server Error" },
      { status: 500 },
    );
  }
}
