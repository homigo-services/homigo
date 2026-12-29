import type { SupabaseClient } from "@supabase/supabase-js";
import {
  indianMobileLookupValues,
  normalizeIndianMobile,
} from "./mobile-normalize";

export interface LiveWorkerMatch {
  id: string;
  worker_code: string | null;
  mobile_number: string;
}

export async function findLiveWorkerByNormalizedMobile(
  supabase: SupabaseClient,
  mobile: string,
): Promise<{
  worker: LiveWorkerMatch | null;
  error: string | null;
  matches: LiveWorkerMatch[];
}> {
  const lookupValues = indianMobileLookupValues(mobile);
  const normalized = normalizeIndianMobile(mobile);
  if (!normalized || lookupValues.length === 0) {
    return { worker: null, error: null, matches: [] };
  }

  const { data, error } = await supabase
    .from("workers")
    .select("id, worker_code, mobile_number")
    .in("mobile_number", lookupValues)
    .is("deleted_at", null);

  if (error) {
    return { worker: null, error: error.message, matches: [] };
  }

  const candidateMatches = matchLiveWorkers(data, normalized);
  if (candidateMatches.length > 0) {
    return finishLookup(candidateMatches);
  }

  // Stored values can still contain +91, spaces, or separators.
  const live = await supabase
    .from("workers")
    .select("id, worker_code, mobile_number")
    .is("deleted_at", null);

  if (live.error) {
    return { worker: null, error: live.error.message, matches: [] };
  }

  return finishLookup(matchLiveWorkers(live.data, normalized));
}

function matchLiveWorkers(
  rows: unknown,
  normalized: string,
): LiveWorkerMatch[] {
  return ((rows ?? []) as Array<Record<string, unknown>>)
    .map((row) => ({
      id: String(row.id),
      worker_code:
        row.worker_code === null || row.worker_code === undefined
          ? null
          : String(row.worker_code),
      mobile_number: String(row.mobile_number ?? ""),
    }))
    .filter((row) => normalizeIndianMobile(row.mobile_number) === normalized);
}

function finishLookup(matches: LiveWorkerMatch[]): {
  worker: LiveWorkerMatch | null;
  error: string | null;
  matches: LiveWorkerMatch[];
} {
  if (matches.length > 1) {
    const ids = matches.map((row) => row.id).join(", ");
    return {
      worker: null,
      error: `Multiple live workers share this mobile number: ${ids}`,
      matches,
    };
  }

  return {
    worker: matches[0] ?? null,
    error: null,
    matches,
  };
}
