import type { SupabaseClient } from "@supabase/supabase-js";
import {
  getWorkerDocumentMaxSizeMb,
  getWorkerStorageBucket,
  WORKER_DOCUMENT_EXTENSIONS,
} from "./config";

const MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/jpg",
  "image/png",
]);

const DOCUMENT_STORAGE_FOLDERS: Record<string, string> = {
  aadhaar: "aadhaar",
  address_proof: "address-proof",
  "address-proof": "address-proof",
  photo: "photo",
  police_verification: "police",
  "police-verification": "police",
  certificate: "certificate",
};

function getExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

export function validateWorkerDocumentUpload(
  fileName: string,
  mimeType: string,
  sizeBytes: number,
): string | null {
  const ext = getExtension(fileName);
  if (!MIME_TYPES.has(mimeType) && !WORKER_DOCUMENT_EXTENSIONS.includes(ext)) {
    return "Please upload a PDF, JPG, JPEG, or PNG file.";
  }

  const maxBytes = getWorkerDocumentMaxSizeMb() * 1024 * 1024;
  if (sizeBytes > maxBytes) {
    return `File must be ${getWorkerDocumentMaxSizeMb()} MB or smaller.`;
  }

  return null;
}

export function buildWorkerDocumentStoragePath(
  documentKey: string,
  fileName: string,
): string {
  const folder =
    DOCUMENT_STORAGE_FOLDERS[documentKey] ??
    documentKey.replace(/[^a-z0-9_-]/gi, "_");
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_") || "document";
  return `${folder}/${Date.now()}-${safeName}`;
}

export async function uploadWorkerDocumentToStorage(
  supabase: SupabaseClient,
  fileBytes: ArrayBuffer,
  fileName: string,
  mimeType: string,
  documentKey: string,
): Promise<{ url: string | null; error: string | null }> {
  const validationError = validateWorkerDocumentUpload(
    fileName,
    mimeType,
    fileBytes.byteLength,
  );
  if (validationError) {
    return { url: null, error: validationError };
  }

  const bucket = getWorkerStorageBucket();
  const path = buildWorkerDocumentStoragePath(documentKey, fileName);

  const { error: uploadError } = await supabase.storage
    .from(bucket)
    .upload(path, fileBytes, {
      upsert: true,
      contentType: mimeType || undefined,
    });

  if (uploadError) {
    return {
      url: null,
      error: `File upload failed: ${uploadError.message}`,
    };
  }

  const signed = await signWorkerDocumentUrl(supabase, path);
  if (!signed) {
    return { url: null, error: "File upload failed: could not create a private preview link." };
  }
  return { url: signed, error: null };
}

/** Object path inside the worker-documents bucket. External URLs stay untouched. */
export function workerDocumentObjectPath(
  fileUrl: string,
  bucket = getWorkerStorageBucket(),
): string | null {
  const trimmed = fileUrl.trim();
  if (!trimmed) return null;
  for (const marker of [`/object/public/${bucket}/`, `/object/sign/${bucket}/`]) {
    const index = trimmed.indexOf(marker);
    if (index >= 0) {
      return decodeURIComponent(trimmed.slice(index + marker.length).split("?")[0] ?? "");
    }
  }
  if (!trimmed.includes("://") && !trimmed.startsWith("/")) return trimmed;
  return null;
}

function isPrivateStorageUrl(fileUrl: string): boolean {
  return fileUrl.includes("/object/public/") || fileUrl.includes("/object/sign/");
}

/**
 * Signed link for a private worker file.
 * Google Drive and other external links are returned unchanged.
 * A bucket URL is omitted when signing fails. It is never returned as-is.
 */
export async function signWorkerDocumentUrl(
  supabase: SupabaseClient,
  fileUrl: string | null | undefined,
): Promise<string | null> {
  const trimmed = fileUrl?.trim() ?? "";
  if (!trimmed) return null;
  const path = workerDocumentObjectPath(trimmed);
  if (!path) {
    if (isPrivateStorageUrl(trimmed)) return null;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    return null;
  }
  if (typeof supabase.storage?.from !== "function") return null;
  const signed = await supabase.storage
    .from(getWorkerStorageBucket())
    .createSignedUrl(path, 60 * 60);
  if (signed.error || !signed.data?.signedUrl) return null;
  return signed.data.signedUrl;
}

const WORKER_MEDIA_FIELDS = [
  "photo_url",
  "aadhaar_url",
  "address_proof_url",
  "police_verification_url",
  "certificate_url",
] as const;

export async function withSignedWorkerMedia<T extends {
  photo_url?: string | null;
  aadhaar_url?: string | null;
  address_proof_url?: string | null;
  police_verification_url?: string | null;
  certificate_url?: string | null;
  worker_documents?: { file_url: string }[];
}>(supabase: SupabaseClient, worker: T): Promise<T> {
  const next = { ...worker };
  for (const field of WORKER_MEDIA_FIELDS) {
    const value = next[field];
    if (typeof value === "string") {
      next[field] = await signWorkerDocumentUrl(supabase, value);
    }
  }
  if (next.worker_documents) {
    next.worker_documents = await Promise.all(
      next.worker_documents.map(async (document) => {
        const signed = await signWorkerDocumentUrl(supabase, document.file_url);
        if (signed) return { ...document, file_url: signed, preview_unavailable: false };
        const hadFile = Boolean(document.file_url?.trim());
        return {
          ...document,
          file_url: "",
          preview_unavailable: hadFile,
        };
      }),
    );
  }
  return next;
}
