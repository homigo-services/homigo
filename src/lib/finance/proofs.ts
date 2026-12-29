import type { SupabaseClient } from "@supabase/supabase-js";

const BUCKET = "finance-proofs";
const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED = new Set(["application/pdf", "image/jpeg", "image/jpg", "image/png"]);

const PROOF_PATH = /^(worker|admin)\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

export function isSafeFinanceProofPath(path: string | null | undefined): boolean {
  const value = String(path ?? "").trim();
  if (!value) return false;
  if (value.includes("..") || value.includes("\\")) return false;
  return PROOF_PATH.test(value);
}

export function proofPathOwnedByWorker(path: string | null | undefined, workerId: string): boolean {
  const value = String(path ?? "").trim();
  if (!isSafeFinanceProofPath(value)) return false;
  return value.startsWith(`worker/${workerId}/`);
}

export function adminCanAccessProofPath(path: string | null | undefined): boolean {
  return isSafeFinanceProofPath(path);
}

export function validateFinanceProof(fileName: string, mimeType: string, sizeBytes: number): string | null {
  const ext = fileName.includes(".") ? fileName.slice(fileName.lastIndexOf(".")).toLowerCase() : "";
  if (!ALLOWED.has(mimeType) && ![".pdf", ".jpg", ".jpeg", ".png"].includes(ext)) {
    return "Upload a PDF, JPG, or PNG file.";
  }
  if (sizeBytes > MAX_BYTES) return "File must be 5 MB or smaller.";
  return null;
}

export async function uploadFinanceProof(
  supabase: SupabaseClient,
  input: { ownerType: "worker" | "admin"; ownerId: string; fileName: string; bytes: Buffer; mimeType: string },
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const invalid = validateFinanceProof(input.fileName, input.mimeType, input.bytes.length);
  if (invalid) return { ok: false, error: invalid };
  const safeName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, "_") || "proof";
  const path = `${input.ownerType}/${input.ownerId}/${Date.now()}-${safeName}`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, input.bytes, {
    contentType: input.mimeType,
    upsert: false,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true, path };
}

export async function createFinanceProofUrl(
  supabase: SupabaseClient,
  path: string,
): Promise<string | null> {
  if (!isSafeFinanceProofPath(path)) return null;
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, 120);
  if (error) return null;
  return data?.signedUrl ?? null;
}
