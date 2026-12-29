import type { SupabaseClient } from "@supabase/supabase-js";
import { documentUrlsFromImportInput } from "./documents";
import { updateExistingGoogleFormWorker } from "./google-form-existing-update";
import { buildWorkerInsertFields } from "./import-fields";
import { findLiveWorkerByNormalizedMobile } from "./live-worker-lookup";
import { isDuplicateMobileWrite } from "./mobile-normalize";
import { importWorkerWithServices } from "./queries";
import type { ImportWorkerInput } from "./types";

export async function importOrUpdateGoogleFormWorker(
  supabase: SupabaseClient,
  input: ImportWorkerInput,
): Promise<{
  error: string | null;
  created: boolean;
  workerId: string | null;
  workerCode: string | null;
  servicesCount: number;
  documentsCount: number;
}> {
  const lookup = await findLiveWorkerByNormalizedMobile(supabase, input.mobile);
  if (lookup.error) {
    return {
      error: lookup.error,
      created: false,
      workerId: null,
      workerCode: null,
      servicesCount: 0,
      documentsCount: 0,
    };
  }

  if (lookup.worker) {
    const updated = await updateExistingGoogleFormWorker(
      supabase,
      { id: lookup.worker.id, worker_code: lookup.worker.worker_code },
      input,
    );
    return {
      error: updated.error,
      created: false,
      workerId: updated.error ? null : lookup.worker.id,
      workerCode: lookup.worker.worker_code,
      servicesCount: updated.servicesCount,
      documentsCount: 0,
    };
  }

  const workerFields = buildWorkerInsertFields(input);
  const documents = documentUrlsFromImportInput(input);
  const inserted = await importWorkerWithServices(
    supabase,
    workerFields,
    input.services,
    documents,
  );

  if (inserted.error && isDuplicateMobileWrite(inserted.error)) {
    const retry = await findLiveWorkerByNormalizedMobile(
      supabase,
      input.mobile,
    );
    if (retry.error) {
      return {
        error: retry.error,
        created: false,
        workerId: null,
        workerCode: null,
        servicesCount: 0,
        documentsCount: 0,
      };
    }
    if (retry.worker) {
      const updated = await updateExistingGoogleFormWorker(
        supabase,
        { id: retry.worker.id, worker_code: retry.worker.worker_code },
        input,
      );
      return {
        error: updated.error,
        created: false,
        workerId: updated.error ? null : retry.worker.id,
        workerCode: retry.worker.worker_code,
        servicesCount: updated.servicesCount,
        documentsCount: 0,
      };
    }
  }

  return {
    error: inserted.error,
    created: Boolean(inserted.workerId),
    workerId: inserted.workerId,
    workerCode: inserted.workerCode,
    servicesCount: inserted.servicesCount,
    documentsCount: inserted.documentsCount,
  };
}
