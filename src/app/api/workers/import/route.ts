import { NextResponse } from "next/server";
import {
  createSupabaseServerClient,
  getWorkersEnvStatus,
} from "@/lib/supabase-server";
import {
  unauthorizedImportResponse,
  verifyWorkersImportSecret,
} from "@/lib/workers/api-auth";
import { mapWorkerError } from "@/lib/workers/errors";
import { importOrUpdateGoogleFormWorker } from "@/lib/workers/google-form-import";
import { googleFormPayloadToImportInput } from "@/lib/workers/import-fields";
import { validateImportWorkerInput } from "@/lib/workers/import-validation";
import { fetchWorkersWithRelations } from "@/lib/workers/queries";
import type { GoogleFormWorkerPayload } from "@/lib/workers/types";

/**
 * Google Apps Script posts form submissions here with WORKERS_IMPORT_SECRET.
 * The admin UI uses POST /api/workers/import/admin instead.
 * This route stays secret-based so that script keeps working.
 * Trade-off: a valid secret can read worker rows, including stored document
 * URL strings. Those strings are not admin-session scoped. After migration 031
 * the worker-documents bucket is private, so an old public object URL does not
 * open the file. In non-production, a missing secret currently allows the call.
 */

export async function GET(request: Request) {
  if (!verifyWorkersImportSecret(request)) {
    return unauthorizedImportResponse();
  }

  try {
    const supabase = createSupabaseServerClient();
    const { data, error } = await fetchWorkersWithRelations(supabase);

    if (error) {
      return NextResponse.json(
        {
          success: false,
          message: error,
          configured: getWorkersEnvStatus(),
        },
        { status: 500 },
      );
    }

    return NextResponse.json({
      success: true,
      workers: data,
      configured: getWorkersEnvStatus(),
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Internal Server Error";
    return NextResponse.json(
      {
        success: false,
        message,
        configured: getWorkersEnvStatus(),
      },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  if (!verifyWorkersImportSecret(request)) {
    return unauthorizedImportResponse();
  }

  try {
    const payload = (await request.json()) as GoogleFormWorkerPayload;
    const input = googleFormPayloadToImportInput(payload);

    const validation = validateImportWorkerInput(input);
    if (!validation.ok) {
      return NextResponse.json(
        { success: false, message: validation.message },
        { status: 400 },
      );
    }

    const supabase = createSupabaseServerClient();
    const result = await importOrUpdateGoogleFormWorker(supabase, input);

    if (result.error || !result.workerId) {
      return NextResponse.json(
        {
          success: false,
          message: mapWorkerError(result.error ?? "Failed to import worker"),
        },
        {
          status: result.error?.includes("Duplicate")
            ? 409
            : result.error?.includes("unavailable")
              ? 503
              : 400,
        },
      );
    }

    return NextResponse.json({
      success: true,
      worker_id: result.workerId,
      worker_code: result.workerCode,
      worker_name: input.fullName.trim(),
      services_count: result.servicesCount,
      documents_count: result.documentsCount,
      message: result.created
        ? "Worker imported successfully"
        : "Worker application updated successfully",
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Internal Server Error";
    return NextResponse.json(
      { success: false, message },
      { status: 500 },
    );
  }
}
