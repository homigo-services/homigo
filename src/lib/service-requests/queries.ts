import type { SupabaseClient } from "@supabase/supabase-js";
import type { ServiceRequest, ServiceRequestStatus } from "./types";
import type { Customer } from "@/lib/customers/types";
import {
  currentWebhookLease,
  isWebhookRpcMissing,
  parseRpcObject,
  WebhookOwnershipLost,
} from "@/lib/whatsapp/webhook-lease";

const TABLE = "service-request";

export interface ServiceRequestCreateInput {
  original_message: string;
  service_type: string;
  issue_type?: string | null;
  preferred_time_slot: string;
  area: string;
  pincode: string;
  address?: string | null;
  service_date: string;
  customer_id: string;
  customer_mobile?: string | null;
  service_frequency?: string | null;
  service_duration?: string | null;
  status?: ServiceRequestStatus;
  rate_card_sent?: boolean;
  rate_card_accepted?: boolean;
}

export type ServiceRequestUpdateInput = Partial<ServiceRequestCreateInput>;

export interface ServiceRequestListOptions {
  status?: string;
  search?: string;
  customerId?: string;
  limit?: number;
}

export interface ServiceRequestWithCustomer extends ServiceRequest {
  customer?: Pick<Customer, "id" | "name" | "mobile" | "preferred_language"> | null;
}

function normalize(row: Record<string, unknown>): ServiceRequest {
  return row as unknown as ServiceRequest;
}

export async function listServiceRequests(
  supabase: SupabaseClient,
  options: ServiceRequestListOptions = {},
): Promise<{ data: ServiceRequestWithCustomer[]; error: string | null }> {
  let query = supabase
    .from(TABLE)
    .select("*")
    .order("created_at", { ascending: false });

  if (options.status && options.status !== "all") {
    query = query.eq("status", options.status);
  }

  if (options.customerId) {
    query = query.eq("customer_id", options.customerId);
  }

  if (options.search?.trim()) {
    const term = options.search.trim();
    query = query.or(
      `service_type.ilike.%${term}%,customer_mobile.ilike.%${term}%,area.ilike.%${term}%`,
    );
  }

  if (options.limit) {
    query = query.limit(options.limit);
  }

  const { data, error } = await query;

  if (error) {
    return { data: [], error: error.message };
  }

  const requests = (data ?? []).map((row) =>
    normalize(row as Record<string, unknown>),
  );

  const customerIds = [...new Set(requests.map((r) => r.customer_id))];
  const customerMap = new Map<
    string,
    Pick<Customer, "id" | "name" | "mobile" | "preferred_language">
  >();

  if (customerIds.length > 0) {
    const { data: customers } = await supabase
      .from("customers")
      .select("id, name, mobile, preferred_language")
      .in("id", customerIds);

    for (const c of customers ?? []) {
      const language = c.preferred_language;
      customerMap.set(String(c.id), {
        id: String(c.id),
        name: String(c.name),
        mobile: String(c.mobile),
        preferred_language:
          language === "mr" || language === "hi" || language === "en" ? language : "en",
      });
    }
  }

  return {
    data: requests.map((r) => ({
      ...r,
      customer: customerMap.get(r.customer_id) ?? null,
    })),
    error: null,
  };
}

export async function getServiceRequestById(
  supabase: SupabaseClient,
  id: string,
): Promise<{
  data: ServiceRequestWithCustomer | null;
  error: string | null;
  notFound: boolean;
}> {
  const { data, error } = await supabase
    .from(TABLE)
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (error) {
    return { data: null, error: error.message, notFound: false };
  }

  if (!data) {
    return { data: null, error: null, notFound: true };
  }

  const request = normalize(data as Record<string, unknown>);

  const { data: customer } = await supabase
    .from("customers")
    .select("id, name, mobile, preferred_language")
    .eq("id", request.customer_id)
    .maybeSingle();

  return {
    data: {
      ...request,
      customer: customer
        ? {
            id: String(customer.id),
            name: String(customer.name),
            mobile: String(customer.mobile),
            preferred_language: customer.preferred_language as Customer["preferred_language"],
          }
        : null,
    },
    error: null,
    notFound: false,
  };
}

export async function createServiceRequest(
  supabase: SupabaseClient,
  input: ServiceRequestCreateInput,
): Promise<{ data: ServiceRequest | null; error: string | null }> {
  const payload = {
    original_message: input.original_message.trim(),
    service_type: input.service_type.trim(),
    issue_type: input.issue_type?.trim() || null,
    preferred_time_slot: input.preferred_time_slot.trim(),
    area: input.area.trim(),
    pincode: input.pincode.trim(),
    address: input.address?.trim() || null,
    service_date: input.service_date,
    customer_id: input.customer_id,
    customer_mobile: input.customer_mobile?.trim() || null,
    service_frequency: input.service_frequency?.trim() || null,
    service_duration: input.service_duration?.trim() || null,
    status: input.status ?? "new",
    rate_card_sent: input.rate_card_sent ?? false,
    rate_card_accepted: input.rate_card_accepted ?? false,
  };

  const lease = currentWebhookLease();
  if (lease) {
    if (lease.lost) throw new WebhookOwnershipLost();
    const fenced = await supabase.rpc("create_service_request_as_owner", {
      p_message_id: lease.messageId,
      p_token: lease.token,
      p_record_id: null,
      p_payload: payload,
    });
    if (fenced.error) {
      if (isWebhookRpcMissing(fenced.error.message)) throw new WebhookOwnershipLost();
      return { data: null, error: fenced.error.message };
    }
    const body = parseRpcObject(fenced.data);
    if (body?.ok !== true) {
      if (body?.error === "ownership_lost") throw new WebhookOwnershipLost();
      return { data: null, error: String(body?.error ?? "service request create failed") };
    }
    const row = body.row;
    if (!row || typeof row !== "object") {
      return { data: null, error: "service request create failed" };
    }
    return { data: normalize(row as Record<string, unknown>), error: null };
  }

  const { data, error } = await supabase
    .from(TABLE)
    .insert(payload)
    .select("*")
    .single();

  if (error) {
    return { data: null, error: error.message };
  }

  return {
    data: normalize(data as Record<string, unknown>),
    error: null,
  };
}

async function updateServiceRequestAsOwner(
  supabase: SupabaseClient,
  id: string,
  patch: Record<string, unknown>,
): Promise<{ data: ServiceRequest | null; error: string | null } | null> {
  const lease = currentWebhookLease();
  if (!lease) return null;
  if (lease.lost) throw new WebhookOwnershipLost();
  const fenced = await supabase.rpc("update_service_request_as_owner", {
    p_message_id: lease.messageId,
    p_token: lease.token,
    p_service_request_id: id,
    p_patch: patch,
  });
  if (fenced.error) {
    if (isWebhookRpcMissing(fenced.error.message)) throw new WebhookOwnershipLost();
    return { data: null, error: fenced.error.message };
  }
  const body = parseRpcObject(fenced.data);
  if (body?.ok !== true) {
    if (body?.error === "ownership_lost") throw new WebhookOwnershipLost();
    return { data: null, error: String(body?.error ?? "service request update failed") };
  }
  const row = body.row;
  if (!row || typeof row !== "object") return { data: null, error: "service request update failed" };
  return { data: normalize(row as Record<string, unknown>), error: null };
}

export async function updateServiceRequestStatus(
  supabase: SupabaseClient,
  id: string,
  status: ServiceRequestStatus,
): Promise<{ data: ServiceRequest | null; error: string | null }> {
  const fenced = await updateServiceRequestAsOwner(supabase, id, { status });
  if (fenced) return fenced;
  const { data, error } = await supabase
    .from(TABLE)
    .update({ status })
    .eq("id", id)
    .select("*")
    .single();

  if (error) {
    return { data: null, error: error.message };
  }

  return {
    data: normalize(data as Record<string, unknown>),
    error: null,
  };
}

export async function updateRateCardSent(
  supabase: SupabaseClient,
  id: string,
  sent: boolean,
): Promise<{ data: ServiceRequest | null; error: string | null }> {
  const fenced = await updateServiceRequestAsOwner(supabase, id, { rate_card_sent: sent });
  if (fenced) return fenced;
  const { data, error } = await supabase
    .from(TABLE)
    .update({ rate_card_sent: sent })
    .eq("id", id)
    .select("*")
    .single();

  if (error) {
    return { data: null, error: error.message };
  }

  return {
    data: normalize(data as Record<string, unknown>),
    error: null,
  };
}

export async function updateRateCardAccepted(
  supabase: SupabaseClient,
  id: string,
  accepted: boolean,
): Promise<{ data: ServiceRequest | null; error: string | null }> {
  const fenced = await updateServiceRequestAsOwner(supabase, id, { rate_card_accepted: accepted });
  if (fenced) return fenced;
  const { data, error } = await supabase
    .from(TABLE)
    .update({ rate_card_accepted: accepted })
    .eq("id", id)
    .select("*")
    .single();

  if (error) {
    return { data: null, error: error.message };
  }

  return {
    data: normalize(data as Record<string, unknown>),
    error: null,
  };
}

export async function updateServiceRequestDetails(
  supabase: SupabaseClient,
  id: string,
  input: {
    area?: string;
    pincode?: string;
    address?: string | null;
    service_date?: string;
    preferred_time_slot?: string;
  },
): Promise<{ data: ServiceRequest | null; error: string | null }> {
  const payload: Record<string, unknown> = {};
  if (input.area !== undefined) payload.area = input.area.trim();
  if (input.pincode !== undefined) payload.pincode = input.pincode.trim();
  if (input.address !== undefined) payload.address = input.address?.trim() || null;
  if (input.service_date !== undefined) payload.service_date = input.service_date;
  if (input.preferred_time_slot !== undefined) {
    payload.preferred_time_slot = input.preferred_time_slot.trim();
  }
  if (Object.keys(payload).length === 0) {
    return { data: null, error: null };
  }

  const fenced = await updateServiceRequestAsOwner(supabase, id, payload);
  if (fenced) return fenced;

  const { data, error } = await supabase
    .from(TABLE)
    .update(payload)
    .eq("id", id)
    .select("*")
    .single();

  if (error) {
    return { data: null, error: error.message };
  }

  return {
    data: normalize(data as Record<string, unknown>),
    error: null,
  };
}

export async function getServiceRequestStats(
  supabase: SupabaseClient,
): Promise<{
  total: number;
  newCount: number;
  rateCardPending: number;
  error: string | null;
}> {
  const { data, error } = await supabase.from(TABLE).select("status, rate_card_accepted");

  if (error) {
    return { total: 0, newCount: 0, rateCardPending: 0, error: error.message };
  }

  const rows = data ?? [];
  return {
    total: rows.length,
    newCount: rows.filter((r) => r.status === "new").length,
    rateCardPending: rows.filter((r) => !r.rate_card_accepted).length,
    error: null,
  };
}
