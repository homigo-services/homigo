import type { SupabaseClient } from "@supabase/supabase-js";
import { buildWorkerInsertFields } from "./import-fields";
import { validateImportWorkerInput } from "./import-validation";
import { resolveServiceIdsByName } from "./service-resolver";
import type { ImportWorkerInput } from "./types";

export interface ExistingWorkerServiceRow {
  worker_id: string;
  service_id: string;
  is_active: boolean | null;
  experience_years: number | null;
}

export interface MergedWorkerServiceInsert {
  worker_id: string;
  service_id: string;
  is_active: true;
  experience_years: number;
}

export interface MergedWorkerServicePlan {
  inserts: MergedWorkerServiceInsert[];
  activateServiceIds: string[];
}

export const EXISTING_WORKER_UPDATE_RPC =
  "apply_existing_google_form_worker_update";

export const EXISTING_WORKER_UPDATE_UNAVAILABLE =
  "Existing worker update is unavailable until the atomic database function is installed.";

export function providedAlternateMobile(
  value: string | undefined,
): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed ? trimmed : null;
}

/** Profile fields for a repeat Google Form import. Status flags stay untouched. */
export function buildExistingGoogleFormWorkerProfileUpdate(
  input: ImportWorkerInput,
): Record<string, unknown> {
  const fields = buildWorkerInsertFields(input);
  const update: Record<string, unknown> = {
    "Full name": fields["Full name"],
    gender: fields.gender,
    qualification: fields.qualification,
    preferred_timing: fields.preferred_timing,
    experience_years: fields.experience_years,
    area: fields.area,
    pincode: fields.pincode,
    address_line: fields.address_line,
    updated_at: new Date().toISOString(),
  };

  const alternateMobile = providedAlternateMobile(input.alternateMobile);
  if (alternateMobile) {
    update.alternatr_mobile = alternateMobile;
  }

  return update;
}

export function planMergedWorkerServices(options: {
  workerId: string;
  existingRows: ExistingWorkerServiceRow[];
  requestedServiceIds: string[];
  newServiceExperienceYears: number;
}): MergedWorkerServicePlan {
  const existingIds = new Set(
    options.existingRows.map((row) => row.service_id),
  );
  const requestedIds = [...new Set(options.requestedServiceIds)];
  const years =
    Number.isFinite(options.newServiceExperienceYears) &&
    options.newServiceExperienceYears >= 0
      ? options.newServiceExperienceYears
      : 0;

  const inserts: MergedWorkerServiceInsert[] = [];
  for (const serviceId of requestedIds) {
    if (existingIds.has(serviceId)) continue;
    inserts.push({
      worker_id: options.workerId,
      service_id: serviceId,
      is_active: true,
      experience_years: years,
    });
    existingIds.add(serviceId);
  }

  return {
    inserts,
    activateServiceIds: requestedIds,
  };
}

export async function resolveGoogleFormServices(
  supabase: SupabaseClient,
  serviceNames: string[],
): Promise<{ ids: string[]; error: string | null }> {
  return resolveServiceIdsByName(supabase, serviceNames);
}

function rpcIsUnavailable(message: string | undefined): boolean {
  const lower = (message ?? "").toLowerCase();
  return (
    lower.includes("could not find the function") ||
    lower.includes("schema cache") ||
    lower.includes("does not exist")
  );
}

export async function updateExistingGoogleFormWorker(
  supabase: SupabaseClient,
  existing: { id: string; worker_code: string | null },
  input: ImportWorkerInput,
): Promise<{
  error: string | null;
  servicesCount: number;
}> {
  const validation = validateImportWorkerInput(input);
  if (!validation.ok) {
    return { error: validation.message, servicesCount: 0 };
  }

  const resolved = await resolveGoogleFormServices(supabase, input.services);
  if (resolved.error) {
    return { error: resolved.error, servicesCount: 0 };
  }

  if (typeof supabase.rpc !== "function") {
    return { error: EXISTING_WORKER_UPDATE_UNAVAILABLE, servicesCount: 0 };
  }

  const profile = buildExistingGoogleFormWorkerProfileUpdate(input);
  const { data, error } = await supabase.rpc(EXISTING_WORKER_UPDATE_RPC, {
    p_worker_id: existing.id,
    p_full_name: profile["Full name"],
    p_gender: profile.gender,
    p_qualification: profile.qualification,
    p_preferred_timing: profile.preferred_timing,
    p_experience_years: profile.experience_years,
    p_area: profile.area,
    p_pincode: profile.pincode,
    p_address_line: profile.address_line,
    p_alternate_mobile: providedAlternateMobile(input.alternateMobile),
    p_service_ids: resolved.ids,
    p_new_service_experience: input.experienceYears,
  });

  if (error) {
    if (rpcIsUnavailable(error.message)) {
      return { error: EXISTING_WORKER_UPDATE_UNAVAILABLE, servicesCount: 0 };
    }
    return { error: error.message, servicesCount: 0 };
  }

  return {
    error: null,
    servicesCount: typeof data === "number" ? data : 0,
  };
}
