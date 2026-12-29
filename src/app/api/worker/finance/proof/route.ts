import { NextResponse } from "next/server";
import { createSupabaseServiceClient } from "@/lib/supabase-server";
import { requireWorkerApiSession } from "@/lib/workers/auth";
import {
  createFinanceProofUrl,
  proofPathOwnedByWorker,
  uploadFinanceProof,
} from "@/lib/finance/proofs";

export async function GET(request: Request) {
  const supabase = createSupabaseServiceClient();
  const auth = await requireWorkerApiSession(supabase, request);
  if (!auth.ok) return auth.response;
  const path = new URL(request.url).searchParams.get("path");
  if (!path || !proofPathOwnedByWorker(path, auth.workerId)) {
    return NextResponse.json({ ok: false, error: "proof_path_forbidden" }, { status: 403 });
  }
  const signed = await createFinanceProofUrl(supabase, path);
  return NextResponse.json({ ok: Boolean(signed), url: signed });
}

export async function POST(request: Request) {
  const supabase = createSupabaseServiceClient();
  const auth = await requireWorkerApiSession(supabase, request);
  if (!auth.ok) return auth.response;

  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ ok: false, error: "file_required" }, { status: 400 });
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  const uploaded = await uploadFinanceProof(supabase, {
    ownerType: "worker",
    ownerId: auth.workerId,
    fileName: file.name,
    bytes,
    mimeType: file.type || "application/octet-stream",
  });
  if (!uploaded.ok) {
    return NextResponse.json(uploaded, { status: 400 });
  }
  return NextResponse.json({ ok: true, proof_path: uploaded.path });
}
